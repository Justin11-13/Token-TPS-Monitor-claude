"""Bounded incremental JSONL reading by byte offset.

* Only complete lines (terminated by ``\\n``) are yielded; a trailing partial line stays unread
  until the writer finishes it.
* Lines longer than ``max_line_bytes`` are skipped in bounded memory and reported.
* Files are opened read-only for short periods; the provider's files are never modified.
* Codex compresses closed sessions to ``*.jsonl.zst``. Those are decompressed on the fly and their
  offsets count decompressed bytes; a compressed file is never appended to, only replaced.
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Protocol

import zstandard

CHUNK = 4 * 1024 * 1024
HEAD_SIG_BYTES = 256
SOURCE_SUFFIXES = (".jsonl", ".jsonl.zst")
COMPRESSED_SUFFIX = ".zst"


def is_source_file(name: str) -> bool:
    return name.lower().endswith(SOURCE_SUFFIXES)


def is_compressed(path: str) -> bool:
    return path.lower().endswith(COMPRESSED_SUFFIX)


class SourceDecodeError(OSError):
    """A compressed log could not be decoded (corrupt, or replaced while being read)."""


class Source(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...


class _Decompressed:
    """Forward-only decompressed view; decoder errors surface as ``SourceDecodeError``."""

    def __init__(self, reader: zstandard.ZstdDecompressionReader) -> None:
        self._reader = reader

    def read(self, size: int = -1, /) -> bytes:
        try:
            return self._reader.read(size)
        except zstandard.ZstdError as exc:
            raise SourceDecodeError(type(exc).__name__) from exc


@contextmanager
def open_source(path: str, offset: int = 0) -> Iterator[Source]:
    """Open a provider log read-only, positioned at ``offset`` (in decompressed bytes for ``.zst``)."""
    with open(path, "rb") as raw:
        if not is_compressed(path):
            raw.seek(offset)
            yield raw
            return
        with zstandard.ZstdDecompressor().stream_reader(raw, read_across_frames=True, closefd=False) as reader:
            source = _Decompressed(reader)
            remaining = offset
            while remaining > 0:
                skipped = source.read(min(remaining, CHUNK))
                if not skipped:
                    break
                remaining -= len(skipped)
            yield source


@dataclass(frozen=True, slots=True)
class FileStat:
    identity: str
    size: int
    mtime_ns: int


@dataclass(frozen=True, slots=True)
class Line:
    offset: int
    end_offset: int  # offset just past the newline: the next checkpoint
    line_no: int
    data: bytes


@dataclass(frozen=True, slots=True)
class OversizedLine:
    offset: int
    end_offset: int
    line_no: int
    head: bytes  # first bytes only, used to classify; never persisted


def stat_file(path: str) -> FileStat:
    st = os.stat(path)
    # On Windows st_ino is the NTFS file index and st_dev the volume serial number.
    return FileStat(identity=f"{st.st_dev}:{st.st_ino}", size=st.st_size, mtime_ns=st.st_mtime_ns)


def head_signature(path: str) -> str | None:
    """Short digest of the first bytes to detect same-path replacement with another file."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(HEAD_SIG_BYTES)
    except OSError:
        return None
    if len(head) < HEAD_SIG_BYTES:
        # Too short to be a stable signature while the first line is still being written.
        return None
    return hashlib.blake2b(head, digest_size=8).hexdigest()


def read_lines(
    path: str,
    start_offset: int,
    start_line: int,
    *,
    max_bytes: int,
    max_line_bytes: int,
    final_line: bool = False,
) -> Generator[Line | OversizedLine, None, None]:
    """Yield complete lines starting at ``start_offset`` until about ``max_bytes`` were read.

    ``final_line`` also yields an unterminated last line at end of file; only for sources that
    can no longer be appended to (compressed archives)."""
    with open_source(path, start_offset) as fh:
        base = start_offset  # file offset of buf[0]
        line_no = start_line
        buf = b""
        skip_head: bytes | None = None
        skip_start = 0
        consumed = 0
        while consumed < max_bytes or skip_head is not None:
            chunk = fh.read(CHUNK)
            if not chunk:
                if final_line and skip_head is not None:
                    yield OversizedLine(offset=skip_start, end_offset=base, line_no=line_no + 1, head=skip_head)
                elif final_line and buf:
                    yield Line(offset=base, end_offset=base + len(buf), line_no=line_no + 1, data=buf.rstrip(b"\r"))
                return
            consumed += len(chunk)
            buf += chunk
            pos = 0
            while (nl := buf.find(b"\n", pos)) >= 0:
                line_no += 1
                end = base + nl + 1
                if skip_head is not None:
                    yield OversizedLine(offset=skip_start, end_offset=end, line_no=line_no, head=skip_head)
                    skip_head = None
                elif nl - pos > max_line_bytes:
                    yield OversizedLine(offset=base + pos, end_offset=end, line_no=line_no, head=buf[pos : pos + 512])
                else:
                    yield Line(offset=base + pos, end_offset=end, line_no=line_no, data=buf[pos:nl].rstrip(b"\r"))
                pos = nl + 1
            base += pos
            buf = buf[pos:]
            if buf and (skip_head is not None or len(buf) > max_line_bytes):
                if skip_head is None:
                    skip_head = buf[:512]
                    skip_start = base
                base += len(buf)
                buf = b""

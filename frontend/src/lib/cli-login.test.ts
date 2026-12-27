import { describe, expect, it } from "vitest";
import { cliName, followWindows, INSTALL, loginStage, loginText, nextCommand } from "./cli-login";
import type { CliLogin, CliLogins } from "./types";

const cli = (patch: Partial<CliLogin> = {}): CliLogin => ({ available: true, source: "path", signed_in: false, window_open: false, ...patch });
const both = (claude: Partial<CliLogin>): CliLogins => ({ script: "C:/synthetic/login.bat", clis: { codex: cli({ signed_in: true }), claude: cli(claude) } });

describe("CLI sign-in", () => {
  it("keeps an unclear answer apart from not signed in", () => {
    expect(loginStage(undefined)).toBe("checking");
    expect(loginStage(cli({ available: false, signed_in: null }))).toBe("missing");
    expect(loginStage(cli({ signed_in: null }))).toBe("unknown");
    expect(loginStage(cli())).toBe("out");
    expect(loginStage(cli({ signed_in: true }))).toBe("in");
    expect(loginStage(cli({ signed_in: true, window_open: true }))).toBe("window");
  });

  it("never shows internal source names", () => {
    for (const source of ["codex-npm", "codex-desktop", "path", null]) expect(cliName("codex", source)).toMatch(/Codex/);
    expect(cliName("claude", "claude-desktop")).toBe("CLI included with Claude Desktop");
    expect(cliName("claude", "path")).toBe("Claude Code CLI");
  });

  it("gives the command for the next step only", () => {
    // The official commands, which scripts/login.bat prints too.
    expect(INSTALL.codex.command).toBe('powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"');
    expect(INSTALL.claude.command).toBe("irm https://claude.ai/install.ps1 | iex");
    const missing = cli({ available: false, signed_in: null, login_command: null });
    expect(nextCommand("codex", missing)).toEqual({ kind: "install", text: INSTALL.codex.command });
    expect(nextCommand("claude", cli({ login_command: "& 'C:/new/claude.exe' auth login" }))).toEqual({ kind: "sign-in", text: "& 'C:/new/claude.exe' auth login" });
    // A backend from before this field.
    expect(nextCommand("claude", cli())?.text).toBe("claude auth login");
    for (const done of [undefined, cli({ signed_in: true }), cli({ signed_in: null }), cli({ window_open: true })]) expect(nextCommand("claude", done)).toBeNull();
  });

  it("says when the window closed without a sign-in, until it is opened again", () => {
    const closed = followWindows(both({ window_open: true }), both({}));
    expect(closed.clis.claude.unfinished).toBe(true);
    expect(loginText("claude", closed.clis.claude)).toMatch(/closed before/);
    expect(followWindows(closed, both({})).clis.claude.unfinished).toBe(true);
    expect(followWindows(closed, both({ window_open: true })).clis.claude.unfinished).toBe(false);
    expect(followWindows(both({ window_open: true }), both({ signed_in: true })).clis.claude.unfinished).toBe(false);
    expect(followWindows(undefined, both({})).clis.claude.unfinished).toBe(false);
  });
});

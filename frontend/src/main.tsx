import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RestartProvider } from "@/lib/restart";
import { ThemeProvider } from "@/lib/theme";
import { UiVersionProvider } from "@/lib/ui-version";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <UiVersionProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider delayDuration={150}>
            <RestartProvider>
              <BrowserRouter>
                <App />
              </BrowserRouter>
            </RestartProvider>
          </TooltipProvider>
        </QueryClientProvider>
      </UiVersionProvider>
    </ThemeProvider>
  </StrictMode>,
);

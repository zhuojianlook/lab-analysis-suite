import { Component, type ErrorInfo, type ReactNode } from "react";
import { Alert, Box, Button } from "@mui/material";

/** Keeps a view that fails to draw from taking the whole tool (or app) down:
 *  shows what went wrong with a Retry instead of a blank window. Give it a
 *  `resetKey` (e.g. the open tab) so moving elsewhere clears the error. */
export class CanvasBoundary extends Component<
  { children: ReactNode; resetKey?: string; what?: string },
  { error: string | null; attempt: number; key?: string }
> {
  state = { error: null as string | null, attempt: 0, key: this.props.resetKey };

  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { error: string | null; key?: string },
  ) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(e: unknown, info: ErrorInfo) {
    console.error(`[${this.props.what ?? "view"}] failed to draw`, e, info.componentStack);
  }

  render() {
    if (this.state.error !== null) {
      return (
        <Box sx={{ flexGrow: 1, display: "grid", placeItems: "center", p: 2 }}>
          <Alert severity="error" sx={{ maxWidth: 560 }} action={
            <Button color="inherit" size="small" onClick={() => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }))}>
              Retry
            </Button>
          }>
            This view couldn't be drawn ({this.state.error}). Your data is safe; try another tab or Retry, and
            please report this message.
          </Alert>
        </Box>
      );
    }
    return (
      <Box key={this.state.attempt} sx={{ display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 }}>
        {this.props.children}
      </Box>
    );
  }
}

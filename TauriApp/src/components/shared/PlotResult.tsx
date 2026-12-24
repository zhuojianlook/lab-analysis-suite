import { useState } from "react";
import { Alert, Box, Button, ListItemText, Menu, MenuItem, Stack } from "@mui/material";
import DownloadIcon from "@mui/icons-material/Download";
import CollectionsIcon from "@mui/icons-material/Collections";
import { saveDownload } from "../../api/client";
import { useFiguresStore } from "../../store/figuresStore";
import type { RunRResponse } from "../../api/types";

/** A choice offered by "Send to Figures" (e.g. the whole figure, or each panel). */
export interface SendChoice { label: string; hint?: string; onClick: (b64: string, index: number) => void }

/** Render the plots (base64 PNG) returned by the R bridge, with per-plot
 *  download and an error panel when the R run failed. `fitHeight` (a CSS
 *  length) caps the image height so a whole figure fits in a viewport.
 *  `sendChoices`: "Send to Figures" opens a menu with these instead of
 *  sending the image straight away. */
export function PlotResult({
  result,
  baseName = "plot",
  fitHeight,
  hold,
  sendChoices,
}: {
  result: RunRResponse | null;
  baseName?: string;
  fitHeight?: string;
  /** Called when a download starts; the returned function is called when it has finished
   *  (Graphs: newer content of the file is not put in place while a figure is being exported). */
  hold?: () => () => void;
  sendChoices?: SendChoice[];
}) {
  const [sendMenu, setSendMenu] = useState<{ el: HTMLElement; b64: string; i: number } | null>(null);
  if (!result) return null;
  const download = (name: string, b64: string, mime: string) => {
    const release = hold?.();
    void saveDownload(name, b64, mime).catch(() => false).finally(() => release?.());
  };
  if (!result.success) {
    return (
      <Alert severity="error" sx={{ mt: 1, whiteSpace: "pre-wrap", fontFamily: "monospace", fontSize: 12 }}>
        {result.stderr || "R run failed."}
      </Alert>
    );
  }
  if (!result.plots || result.plots.length === 0) {
    return <Alert severity="info" sx={{ mt: 1 }}>R ran successfully but produced no plot.</Alert>;
  }
  const exports = result.exports ?? [];
  return (
    <Stack spacing={2} sx={{ mt: 1 }}>
      {result.plots.map((b64, i) => {
        const exp = exports[i];
        return (
          <Box key={i}>
            <Box
              component="img"
              src={`data:image/png;base64,${b64}`}
              alt={`${baseName} ${i + 1}`}
              sx={{
                maxWidth: "100%",
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 1,
                background: "#fff",
                ...(fitHeight && { display: "block", maxHeight: fitHeight, width: "auto", objectFit: "contain" }),
              }}
            />
            <Box sx={{ mt: 0.5, display: "flex", gap: 1, flexWrap: "wrap" }}>
              <Button
                size="small"
                startIcon={<DownloadIcon />}
                onClick={() => download(`${baseName}_${i + 1}.png`, b64, "image/png")}
              >
                Download PNG
              </Button>
              <Button
                size="small"
                startIcon={<CollectionsIcon />}
                onClick={(e) => (sendChoices?.length
                  ? setSendMenu({ el: e.currentTarget, b64, i })
                  : useFiguresStore.getState().add(b64, `${baseName}_${i + 1}`, baseName))}
              >
                Send to Figures{sendChoices?.length ? "…" : ""}
              </Button>
              {exp && (
                <Button
                  size="small"
                  startIcon={<DownloadIcon />}
                  onClick={() =>
                    download(
                      `${baseName}_${i + 1}.${exp.format === "tiff" ? "tiff" : "png"}`,
                      exp.b64,
                      exp.format === "tiff" ? "image/tiff" : "image/png",
                    )
                  }
                >
                  Download {exp.format === "tiff" ? "TIFF" : "PNG"} (export)
                </Button>
              )}
            </Box>
          </Box>
        );
      })}
      <Menu anchorEl={sendMenu?.el} open={!!sendMenu} onClose={() => setSendMenu(null)}>
        {sendMenu && sendChoices?.map((c) => (
          <MenuItem key={c.label} onClick={() => { c.onClick(sendMenu.b64, sendMenu.i); setSendMenu(null); }} sx={{ maxWidth: 360 }}>
            <ListItemText primary={c.label} secondary={c.hint} slotProps={{ secondary: { sx: { whiteSpace: "normal" } } }} />
          </MenuItem>
        ))}
      </Menu>
    </Stack>
  );
}

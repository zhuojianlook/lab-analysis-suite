import { useEffect, useState } from "react";
import { Box, ButtonBase, Popover, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { SECTOR_COLOURS, isHex } from "./circosModel";

const SWATCHES = [...SECTOR_COLOURS, "#2166AC", "#B2182B", "#FFFFFF", "#ECEFF1", "#BDBDBD", "#000000", "#138D90", "#1ABC9C"];

/** A colour swatch that opens a small picker (system colour dialog, hex field, presets). */
export function ColourField({
  value, onChange, label, size = 22, allowNone, disabled,
}: {
  value: string | null;
  onChange: (hex: string | null) => void;
  label: string;
  size?: number;
  /** Offer "None" (e.g. no cell border). */
  allowNone?: boolean;
  disabled?: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const six = value && isHex(value) ? value.slice(0, 7) : "#FFFFFF";
  return (
    <>
      <Tooltip title={label}>
        <span>
          <ButtonBase
            aria-label={label}
            disabled={disabled}
            onClick={(e) => setAnchor(e.currentTarget)}
            sx={{
              width: size, height: size, borderRadius: 0.75, border: "1px solid", borderColor: "divider", flexShrink: 0,
              background: value ?? "repeating-linear-gradient(45deg,#555 0 3px,transparent 3px 6px)",
            }}
          />
        </span>
      </Tooltip>
      <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: "bottom", horizontal: "left" }}>
        <Box sx={{ p: 1.5, width: 216 }}>
          <Typography variant="caption" color="text.secondary">{label}</Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 0.5, my: 1 }}>
            {SWATCHES.map((c) => (
              <ButtonBase key={c} aria-label={c} onClick={() => onChange(c)}
                sx={{ height: 20, borderRadius: 0.5, bgcolor: c, border: "1px solid", borderColor: value === c ? "primary.main" : "divider" }} />
            ))}
          </Box>
          <Stack direction="row" spacing={1} alignItems="center">
            <Box component="input" type="color" value={six} aria-label="Pick a colour"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value.toUpperCase())}
              sx={{ width: 36, height: 30, p: 0, border: 0, bgcolor: "transparent", cursor: "pointer" }} />
            <TextField size="small" value={text} placeholder="#RRGGBB" slotProps={{ htmlInput: { "aria-label": "Hex colour" } }}
              onChange={(e) => {
                setText(e.target.value);
                const v = e.target.value.trim();
                if (isHex(v)) onChange(v.toUpperCase());
              }} />
          </Stack>
          {allowNone && (
            <ButtonBase onClick={() => { onChange(null); setAnchor(null); }} sx={{ mt: 1, fontSize: 12, color: "text.secondary" }}>None</ButtonBase>
          )}
        </Box>
      </Popover>
    </>
  );
}

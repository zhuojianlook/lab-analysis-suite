"""Circos plot tool — the circlize R script and rendering (spec §4.5, §5).

The script is built from a fixed template: Python writes a header of R
assignments (every value escaped / validated here), then a static body that
draws the figure. Rules (stricter than graph_plot's):
- strings only through _resc(): NUL dropped, lone surrogates → U+FFFD, `\\`
  and `"` escaped, control characters and EVERY non-ASCII character written
  as \\uXXXX (\\U{XXXXXX} above U+FFFF) so the script is pure ASCII;
- numbers only through _r_num() (repr(float) or NA), integers through int();
- colours only if they match ^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$, fonts only
  from the allowlist, enum values only from fixed tables;
- per-position data go in as literal vectors (no CSV parsing in R);
- never name an R variable `bg`.
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence

import circos_import as ci
import circos_layout as cl
import r_bridge

_HEX = re.compile(r"^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$")
_PDF_FAMILY = {"Arial": "Helvetica", "Helvetica": "Helvetica", "Times New Roman": "Times",
               "Courier New": "Courier"}
MIME = {"png": "image/png", "pdf": "application/pdf", "svg": "image/svg+xml", "tiff": "image/tiff"}
FORMATS = tuple(MIME)
FOOTER_SEP = "\x1f"     # between the automatic footer's sentences: lines break there first
RING_LABEL_WARNING = ("Ring numbers (3, 4.1 …) do not fit at this size and are left out: make the rings taller "
                      "or the figure larger, or turn them off.")
CENTRE_WARNING = ("The centre text is too big for the inner circle and is left out: shorten it or put it "
                  "in the caption.")


# ── R literals ──────────────────────────────────────────────────────────────

def _resc(s: Any) -> str:
    """Body of an R double-quoted string literal, pure ASCII."""
    t = ci.clean_text(s)
    out = []
    for ch in t:
        o = ord(ch)
        if ch == "\\":
            out.append("\\\\")
        elif ch == '"':
            out.append('\\"')
        elif 0x20 <= o < 0x7F:
            out.append(ch)
        elif o > 0xFFFF:
            out.append("\\U{%x}" % o)
        else:
            out.append("\\u%04x" % o)
    return "".join(out)


def _r_str(s: Any) -> str:
    return '"' + _resc(s) + '"'


def _r_vec(items: Sequence[Any]) -> str:
    if not items:
        return "character(0)"
    return "c(" + ", ".join(_r_str(i) for i in items) + ")"


def _r_num(x: Any) -> str:
    if isinstance(x, bool) or x is None:
        return "NA"
    try:
        v = float(x)
    except (TypeError, ValueError):
        return "NA"
    return repr(v) if math.isfinite(v) else "NA"


def _r_nums(xs: Sequence[Any]) -> str:
    if not xs:
        return "numeric(0)"
    return "c(" + ", ".join(_r_num(x) for x in xs) + ")"


def _r_ints(xs: Sequence[Any]) -> str:
    if not xs:
        return "integer(0)"
    return "c(" + ", ".join(f"{int(x)}L" for x in xs) + ")"


def _r_col(c: Any, default: str = "#000000") -> str:
    return _r_str(c if isinstance(c, str) and _HEX.match(c) else default)


def _r_cols(cs: Sequence[Any], default: str = "#000000") -> str:
    if not cs:
        return "character(0)"
    return "c(" + ", ".join(_r_col(c, default) for c in cs) + ")"


def _r_bool(b: Any) -> str:
    return "TRUE" if b else "FALSE"


def safe_file_name(name: str, ext: str) -> str:
    base = re.sub(r'[/\\:*?"<>|\x00-\x1f]', "", ci.clean_text(name or "")).strip().strip(".") or "Circos plot"
    return f"{base[:120]}.{ext}"


# ── Script ──────────────────────────────────────────────────────────────────

R_PREAMBLE = """for (.l in c("en_US.UTF-8", "C.UTF-8", "English_United States.utf8"))
  if (nzchar(suppressWarnings(Sys.setlocale("LC_CTYPE", .l)))) break
if (!requireNamespace("circlize", quietly = TRUE)) { cat("@@ERROR:missing_package circlize\\n"); quit(status = 3) }
suppressPackageStartupMessages(library(circlize))
"""

R_BODY = r'''
.cex <- function(pt) pt / 12
.open_dev <- function() {
  if (.out_fmt == "pdf") {
    if (isTRUE(capabilities("cairo"))) {
      grDevices::cairo_pdf(.out_file, width = .W, height = .H, family = .font, bg = .page_col)
    } else {
      .font <<- .pdf_family
      grDevices::pdf(.out_file, width = .W, height = .H, useDingbats = FALSE, bg = .page_col)
    }
  } else if (.out_fmt == "svg") {
    if (requireNamespace("svglite", quietly = TRUE)) {
      svglite::svglite(.out_file, width = .W, height = .H, bg = .page_col)
    } else {
      grDevices::svg(.out_file, width = .W, height = .H, family = .font, bg = .page_col)
    }
  } else if (.out_fmt == "tiff") {
    .mpfig_dev("tiff", .out_file, width = .W, height = .H, units = "in", res = .res, bg = .page_col,
               compression = "lzw")
  } else {
    .mpfig_dev("png", .out_file, width = .W, height = .H, units = "in", res = .res, bg = .page_col)
  }
}
# balanced wrap: the fewest lines that fit width_in, and among those the one whose longest line is
# shortest (centred labels / footers read better than a greedy fill with a short last line)
.bal <- function(tk, cex, width_in, font = 1, join = " ") {
  n <- length(tk)
  if (!n) return("")
  if (n == 1) return(tk)
  Wm <- matrix(Inf, n, n)
  for (i in 1:n) for (j in i:n)
    Wm[i, j] <- strwidth(paste(tk[i:j], collapse = join), units = "inches", cex = cex, font = font)
  L <- c(0, rep(Inf, n)); M <- c(0, rep(Inf, n)); P <- integer(n + 1)
  for (j in 1:n) for (i in 1:j) {
    w <- Wm[i, j]
    if (w > width_in && i < j) next   # a single over-long token stands alone
    l <- L[i] + 1; m <- max(M[i], w)
    if (l < L[j + 1] || (l == L[j + 1] && m < M[j + 1] - 1e-9)) { L[j + 1] <- l; M[j + 1] <- m; P[j + 1] <- i }
  }
  out <- character(0); j <- n
  while (j >= 1) { i <- P[j + 1]; out <- c(paste(tk[i:j], collapse = join), out); j <- i - 1L }
  out
}
.wrap_in <- function(s, cex, width_in, font = 1, sep = NULL, join = sep) {
  out <- character(0)
  for (para in strsplit(s, "\n", fixed = TRUE)[[1]]) {
    if (!is.null(sep) && grepl(sep, para, fixed = TRUE)) {
      segs <- strsplit(para, sep, fixed = TRUE)[[1]]
      # sentence by sentence when every sentence fits on a line, else word by word
      if (all(strwidth(segs, units = "inches", cex = cex, font = font) <= width_in)) {
        out <- c(out, .bal(segs, cex, width_in, font, join))
        next
      }
      para <- gsub(sep, join, para, fixed = TRUE)
    }
    out <- c(out, .bal(strsplit(para, " ", fixed = TRUE)[[1]], cex, width_in, font, " "))
  }
  out
}
# "log2" -> log with a subscript 2 (plotmath built from pieces; user text is never parsed as R)
.pm_pat <- "log2(?![0-9])"
.pm <- function(s, bold = FALSE) {
  if (!length(s) || is.na(s) || !grepl(.pm_pat, s, perl = TRUE)) return(s)
  st <- as.integer(gregexpr(.pm_pat, s, perl = TRUE)[[1]])
  parts <- character(0); prev <- 1L
  for (p in st) { parts <- c(parts, substr(s, prev, p - 1L)); prev <- p + 4L }
  parts <- c(parts, substr(s, prev, nchar(s)))
  args <- list(parts[1])
  for (k in seq_along(st)) args <- c(args, list(quote(log[2]), parts[k + 1L]))
  e <- as.call(c(list(as.name("paste")), args))
  if (bold) e <- as.call(list(as.name("bold"), e))
  as.expression(e)
}
.sw <- function(s, cx, font = 1) {
  if (!length(s)) return(0)
  vapply(s, function(x) strwidth(.pm(x, font == 2), units = "inches", cex = cx, font = font), 0)
}
.num_lab <- function(x) vapply(x, function(v) {
  if (abs(v) < 1e-12) v <- 0
  format(signif(v, 3), trim = TRUE, drop0trailing = TRUE)
}, "")
# colour-bar ticks: evenly spaced, always both ends (so the reader sees where the scale stops) and 0 when
# the scale crosses it. The finest nice step (1, 2, 2.5, 5 x 10^k) that divides both ends and gives at
# most nmax ticks; else the ends, their halves and 0 (diverging) or 3-5 even steps (sequential).
.ticks <- function(lo, hi, nmax) {
  on <- function(x, st) abs(x / st - round(x / st)) < 1e-6
  for (st in sort(as.vector(outer(c(1, 2, 2.5, 5), 10^(-6:6))))) {
    if (!on(lo, st) || !on(hi, st)) next
    n <- round((hi - lo) / st) + 1
    if (n <= nmax && n >= 2) return(seq(lo, hi, length.out = n))
  }
  if (lo < 0 && hi > 0) {
    if (nmax >= 5 && isTRUE(all.equal(-lo, hi))) return(c(lo, lo / 2, 0, hi / 2, hi))
    return(c(lo, 0, hi))
  }
  seq(lo, hi, length.out = max(2, min(5, nmax)))
}
.dark <- function(col) {
  v <- grDevices::col2rgb(col)[, 1] / 255
  if (sum(c(0.2126, 0.7152, 0.0722) * v) > 0.5) grDevices::rgb(v[1] * 0.62, v[2] * 0.62, v[3] * 0.62) else col
}
.fit <- character(0)
.flag <- function(what) .fit <<- unique(c(.fit, what))

circos.clear()
.open_dev()
par(family = .font)

.n_sec <- length(sec_ids)
.npos <- length(pos_gene)
# text scales with the page below 12 x 10 in (not below 5 pt) unless the sizes are print sizes
.fs <- if (.scale_text) min(1, .W / 12, .H / 10) else 1
.sc <- function(pt) max(min(5, pt), pt * .fs)
.pt_title <- .sc(.pt_title); .pt_sector <- .sc(.pt_sector); .pt_centre <- .sc(.pt_centre)
.pt_legend <- .sc(.pt_legend); .pt_footer <- .sc(.pt_footer); .pt_gene <- .sc(.pt_gene)
.lpt <- .pt_legend
.lcex <- .cex(.lpt)

# ---- legend column width (shrink the legend font, not below 5 pt, when it is too wide)
.Lw <- 0
if (.legend_on) {
  .ent <- c(paste0("00  ", sec_labels), link_leg_labels, "(outer → inner)")
  .hdr <- c("Pathways", if (length(link_leg_labels)) "Links")
  for (.tr in .tracks) if (isTRUE(.tr$legend)) {
    .ent <- c(.ent, .tr$sub, .tr$na_label)
    .hdr <- c(.hdr, .tr$title)
  }
  # long entries wrap onto a second line; headers do not wrap (the font shrinks instead)
  .Lcap <- min(4.5, 0.27 * .W)
  .lw_need <- function(cx) max(c(pmin(.sw(.ent, cx), .Lcap - 0.48) + 0.43, .sw(.hdr, cx, 2) + 0.12), na.rm = TRUE)
  while (.lw_need(.cex(.lpt)) > .Lcap && .lpt > 5) .lpt <- max(5, .lpt - 0.5)
  if (.lw_need(.cex(.lpt)) > .Lcap + 0.05) .flag("legend")
  .lcex <- .cex(.lpt)
  .Lw <- min(.Lcap, max(1.4, .lw_need(.lcex) + 0.05))
}
.tcex <- .cex(.pt_title); .fcex <- .cex(.pt_footer)
.title_lines <- if (.show_title && nzchar(.title)) .wrap_in(.title, .tcex, .W - 0.4) else character(0)
.foot_lines <- if (nzchar(.footer)) .wrap_in(.footer, .fcex, .W - 0.5, sep = "\037", join = " ") else character(0)
.oma_top <- if (length(.title_lines)) 0.4 + length(.title_lines) * 1.25 * .tcex + 0.3 else 0.3
.oma_bot <- if (length(.foot_lines)) 0.3 + length(.foot_lines) * 1.3 * .fcex + 0.3 else 0.3
if (.legend_on) layout(matrix(1:2, 1), widths = c(.W - .Lw, .Lw))
par(mar = c(0, 0, 0, 0), oma = c(.oma_bot, 0, .oma_top, 0), family = .font, xpd = NA)
.pw <- .W - .Lw
.ph <- .H - (.oma_top + .oma_bot) * par("csi")

# ---- fit: circle radius (inches), pathway-label size, gene-label size, ring-label gap
.track_h <- 0
.ring_labs <- character(0)
for (.tr in .tracks) {
  .track_h <- .track_h + length(.tr$vals) * (.tr$h + 0.008)
  .ring_labs <- c(.ring_labs, if (length(.tr$vals) > 1) paste0(.tr$ring, ".", seq_along(.tr$vals)) else as.character(.tr$ring))
}
.ring_lab_on <- .ring_labels && length(.tracks) > 0
.gene_fit <- function(r_in, deg_per) {
  f <- function(g) {
    mw <- max(strwidth(pos_gene, units = "inches", cex = .cex(g)))
    rl <- 0.984 - .sec_h - (mw + 0.06) / r_in
    c(0.9 * 2 * pi * max(0.02, rl) * r_in * deg_per / 360 * 72 - g, mw, rl)
  }
  if (f(.pt_gene)[1] >= 0) return(c(.pt_gene, f(.pt_gene)[2:3]))
  lo <- 0.5; hi <- .pt_gene
  for (it in 1:30) { mid <- (lo + hi) / 2; if (f(mid)[1] >= 0) lo <- mid else hi <- mid }
  c(lo, f(lo)[2:3])
}
.sec_wrap <- function(spt, r_in, sec_deg) {
  lines <- vector("list", .n_sec); numbered <- rep(FALSE, .n_sec)
  cx <- .cex(spt)
  for (k in seq_len(.n_sec)) {
    # measured wrap to the arc at the first label line (the sector plus a third of the gap on each side)
    avail <- (sec_deg[k] + 0.6 * .gap) / 360 * 2 * pi * (1 + 0.5 * .sec_h) * r_in
    ln <- .bal(strsplit(sec_labels[k], " ", fixed = TRUE)[[1]], cx, avail)
    if (sec_deg[k] < 8 || length(ln) > 4) { numbered[k] <- TRUE; lines[[k]] <- as.character(k); next }
    if (.show_counts) {
      cnt <- sprintf(if (sec_n[k] == 1) "(%d gene)" else "(%d genes)", sec_n[k])
      last <- paste(ln[length(ln)], cnt)
      # the count joins the last line when that still fits, else it gets its own line
      if (strwidth(last, units = "inches", cex = cx) <= avail) ln[length(ln)] <- last else ln <- c(ln, cnt)
    }
    lines[[k]] <- ln
  }
  list(lines = lines, numbered = numbered)
}
.theta <- function(gaps, sec_deg) .start - cumsum(c(0, head(sec_deg + gaps, -1))) - sec_deg / 2
# the largest radius at which every pathway label stays inside the panel
.lab_fit <- function(spt, r_in, gaps, sec_deg) {
  sl <- .sec_wrap(spt, r_in, sec_deg)
  th <- .theta(gaps, sec_deg) * pi / 180
  lh <- spt / 72 * 1.22; cx <- .cex(spt); a <- 1 + 0.5 * .sec_h
  best <- min(.pw, .ph) / 2 / 1.02
  for (k in seq_len(.n_sec)) {
    ln <- sl$lines[[k]]
    ext <- length(ln) * lh + 0.04
    hw <- max(strwidth(ln, units = "inches", cex = cx)) / 2
    cc <- abs(cos(th[k])); ss <- abs(sin(th[k]))
    if (cc > 1e-6) best <- min(best, (.pw / 2 - 0.03 - ext * cc - hw * ss) / (a * cc))
    if (ss > 1e-6) best <- min(best, (.ph / 2 - 0.03 - ext * ss - hw * cc) / (a * ss))
  }
  best
}
.rmax <- min(.pw, .ph) / 2
.spt <- .pt_sector
.r_in <- .rmax / 1.22
.gaps <- rep(.gap, .n_sec)
.rl_pt <- 0
for (.it in 1:60) {
  .deg_per <- (360 - sum(.gaps)) / .npos
  .sec_deg <- sec_n * .deg_per
  .rn <- .lab_fit(.spt, .r_in, .gaps, .sec_deg)
  if (.rn < 0.62 * .rmax && .spt > 5) { .spt <- max(5, .spt - 0.5); next }
  .done <- abs(.rn - .r_in) < 0.003
  .r_in <- max(0.25, .rn)
  if (.ring_lab_on) {
    gp <- .gene_fit(.r_in, .deg_per)
    # digits are ~0.72 em tall: a label fits a ring step (ring + margin) up to step / 0.9 pt;
    # aim for 0.8 x the legend font but not below 6 pt (or the legend font if smaller)
    hmin <- min(vapply(.tracks, function(t) t$h, 0))
    .rl_pt <- min(max(.lpt * 0.8, min(6, .lpt)), (hmin + 0.008) * .r_in * 72 / 0.9)
    if (.rl_pt >= 5) {
      r_min <- max(0.1, gp[3] - .track_h + 0.02)
      w <- max(strwidth(.ring_labs, units = "inches", cex = .cex(.rl_pt))) + 0.06
      g_new <- max(.gap, w / (r_min * .r_in) * 180 / pi)
      if (abs(g_new - .gaps[.n_sec]) > 0.05) { .gaps[.n_sec] <- g_new; .done <- FALSE }
    }
  }
  if (.done) break
}
if (.rn < 0.62 * .rmax) .flag("pathway names")
.xl <- .pw / (2 * .r_in * 1.04); .yl <- .ph / (2 * .r_in * 1.04)

# ---- circle
circos.par(start.degree = .start, clock.wise = TRUE, gap.after = .gaps,
           cell.padding = c(0, 0, 0, 0), track.margin = c(0.004, 0.004), points.overflow.warning = FALSE,
           canvas.xlim = c(-.xl, .xl), canvas.ylim = c(-.yl, .yl))
circos.initialize(factor(pos_sector, levels = sec_ids), xlim = cbind(rep(0, .n_sec), sec_n))
.r_in <- par("pin")[1] / diff(par("usr")[1:2])
.deg_per <- (360 - sum(.gaps)) / .npos
.sec_deg <- sec_n * .deg_per
.gf <- .gene_fit(.r_in, .deg_per)
.gene_pt <- .gf[1]
.gene_cex <- .cex(.gene_pt)
if (.gene_pt < 5) .flag("genes")
cat(sprintf("@@GENEPT:%.2f\n", .gene_pt))
cat(sprintf("@@SECPT:%.2f\n", .spt))

# ring 1: pathway arcs + bent labels
.scex <- .cex(.spt)
.lh_in <- .spt / 72 * 1.22
.dy <- .lh_in / (.sec_h * .r_in)
.sw_ <- .sec_wrap(.spt, .r_in, .sec_deg)
.sec_lines <- .sw_$lines
.numbered <- .sw_$numbered
.sec_leg <- ifelse(.numbered, paste0(seq_len(.n_sec), "  ", sec_labels), sec_labels)
circos.track(ylim = c(0, 1), track.height = .sec_h, bg.border = NA, panel.fun = function(x, y) {
  k <- match(CELL_META$sector.index, sec_ids)
  circos.rect(CELL_META$xlim[1], 0, CELL_META$xlim[2], 1, col = sec_cols[k], border = NA)
  ln <- .sec_lines[[k]]
  nl <- length(ln)
  th <- circlize(CELL_META$xcenter, 1)[1, "theta"]
  bottom <- sin(th / 180 * pi) < 0
  for (i in seq_len(nl)) {
    circos.text(CELL_META$xcenter, 1.5 + ((if (bottom) i - 1 else nl - i) * .dy), ln[i],
                facing = "bending.inside", niceFacing = TRUE, cex = .scex, col = .dark(sec_cols[k]), adj = c(0.5, 0))
  }
})

# ring 2: gene names (anchored at the inner edge, growing outwards)
.maxw <- max(strwidth(pos_gene, units = "inches", cex = .gene_cex))
circos.track(ylim = c(0, 1), track.height = (.maxw + 0.06) / .r_in, bg.border = NA, panel.fun = function(x, y) {
  i <- which(pos_sector == CELL_META$sector.index)
  circos.text(pos_x[i] - 0.5, rep(0.02, length(i)), pos_gene[i], facing = "clockwise", niceFacing = TRUE,
              adj = c(0, 0.5), cex = .gene_cex)
})

# value rings, outer -> inner
.ring_r <- numeric(0)
for (.tr in .tracks) {
  .colf <- colorRamp2(.tr$breaks, .tr$cols)
  for (.j in seq_along(.tr$vals)) {
    .v <- .tr$vals[[.j]]
    .yl <- if (.tr$kind == "heatmap") c(0, 1) else c(.tr$lo, .tr$hi)
    circos.track(ylim = .yl, track.height = .tr$h,
                 bg.border = if (.tr$kind == "heatmap") NA else "#CFD8DC",
                 bg.col = if (.tr$kind == "heatmap") NA else "#FAFAFA",
                 panel.fun = function(x, y) {
      i <- which(pos_sector == CELL_META$sector.index)
      vv <- .v[i]; xx <- pos_x[i]
      vc <- pmin(pmax(vv, .tr$lo), .tr$hi)
      cc <- ifelse(is.na(vv), .tr$na, .colf(ifelse(is.na(vc), 0, vc)))
      if (.tr$kind == "heatmap") {
        circos.rect(xx - 1, 0, xx, 1, col = cc, border = if (is.na(.tr$border)) NA else .tr$border, lwd = 0.6)
      } else {
        ok <- !is.na(vv)
        base <- if (.tr$lo < 0 && .tr$hi > 0) 0 else .tr$lo
        if (.tr$lo < 0 && .tr$hi > 0) circos.lines(CELL_META$xlim, c(0, 0), col = "#B0BEC5", lwd = 0.5)
        if (any(ok)) {
          if (.tr$kind == "bars") circos.rect(xx[ok] - 0.85, base, xx[ok] - 0.15, vc[ok], col = cc[ok], border = NA)
          else circos.points(xx[ok] - 0.5, vc[ok], pch = 16, col = cc[ok], cex = 0.7)
        }
      }
    })
    .ti <- get.current.track.index()
    .ring_r <- c(.ring_r, mean(c(get.cell.meta.data("cell.bottom.radius", sector.index = sec_ids[1], track.index = .ti),
                                 get.cell.meta.data("cell.top.radius", sector.index = sec_ids[1], track.index = .ti))))
  }
}

# ring numbers in the gap before the first pathway
if (.ring_lab_on && (.rl_pt < 5 || length(.ring_r) != length(.ring_labs))) {
  .flag("ring numbers"); cat("@@RINGLAB:off\n")
} else if (.ring_lab_on) {
  .th <- .start + .gaps[.n_sec] / 2
  .srt <- ((.th - 90 + 180) %% 360) - 180
  if (.srt > 90 || .srt < -90) .srt <- .srt + 180
  text(.ring_r * cos(.th / 180 * pi), .ring_r * sin(.th / 180 * pi), .ring_labs, srt = .srt,
       cex = .cex(.rl_pt), col = "#455A64")
}

# links (first layer at the bottom)
for (.lk in .links) {
  if (!length(.lk$a)) next
  for (k in seq_along(.lk$a)) {
    a <- .lk$a[k]; b <- .lk$b[k]
    col <- adjustcolor(.lk$col[k], alpha.f = .lk$alpha)
    if (.lk$style == "ribbon") {
      w <- .lk$width / 2
      circos.link(pos_sector[a], c(pos_x[a] - 0.5 - w, pos_x[a] - 0.5 + w),
                  pos_sector[b], c(pos_x[b] - 0.5 - w, pos_x[b] - 0.5 + w),
                  col = col, border = NA, h.ratio = 0.6)
    } else {
      circos.link(pos_sector[a], pos_x[a] - 0.5, pos_sector[b], pos_x[b] - 0.5,
                  col = col, lwd = .lk$width, h.ratio = 0.6)
    }
  }
}

# centre text, drawn last on a white rounded box (85 % opaque, text + 1 mm) so the links never cross it
# (a halo alone left it hard to read over the ribbons; the old disc veiled the links). The text shrinks
# (not below 6 pt, or the set size if smaller) until the box's half-diagonal is <= 0.45 x the innermost
# ring radius; if it is still more than 0.7 x that radius it is left out (caption) and render says so.
.rrect <- function(x0, y0, x1, y1, rad, col) {
  rad <- min(rad, (x1 - x0) / 2, (y1 - y0) / 2)
  a <- seq(0, pi / 2, length.out = 8)
  cx <- c(x1 - rad, x0 + rad, x0 + rad, x1 - rad); cy <- c(y1 - rad, y1 - rad, y0 + rad, y0 + rad)
  px <- c(cx[1] + rad * cos(a), cx[2] + rad * cos(a + pi / 2), cx[3] + rad * cos(a + pi), cx[4] + rad * cos(a + 1.5 * pi))
  py <- c(cy[1] + rad * sin(a), cy[2] + rad * sin(a + pi / 2), cy[3] + rad * sin(a + pi), cy[4] + rad * sin(a + 1.5 * pi))
  polygon(px, py, col = col, border = NA)
}
if (nzchar(.centre)) {
  .inner <- get_most_inside_radius() * .r_in
  .cpad <- 1 / 25.4
  .hd <- function(pt) {
    cx <- .cex(pt)
    sqrt((strwidth(.centre, units = "inches", cex = cx) / 2 + .cpad)^2 +
         (strheight(.centre, units = "inches", cex = cx) / 2 + .cpad)^2)
  }
  .cmin <- min(6, .pt_centre)
  .cpt <- .pt_centre
  while (.hd(.cpt) > 0.45 * .inner && .cpt > .cmin) .cpt <- max(.cmin, .cpt - 0.5)
  if (.hd(.cpt) > 0.7 * .inner + 1e-6) {
    cat("@@CENTRE:off\n")
  } else {
    .ccex <- .cex(.cpt)
    .bw <- strwidth(.centre, units = "inches", cex = .ccex) / 2 + .cpad
    .bh2 <- strheight(.centre, units = "inches", cex = .ccex) / 2 + .cpad
    .rrect(-.bw / .r_in, -.bh2 / .r_in, .bw / .r_in, .bh2 / .r_in, .cpad / .r_in,
           grDevices::adjustcolor("white", alpha.f = 0.85))
    text(0, 0, .centre, cex = .ccex, col = "#263238")
    cat(sprintf("@@CENTREPT:%.2f\n", .cpt))
  }
}
circos.clear()

# title and footer
for (k in seq_along(.title_lines)) {
  mtext(.pm(.title_lines[k]), side = 3, outer = TRUE, cex = .tcex, col = "#111111",
        line = .oma_top - 0.4 - k * 1.25 * .tcex, padj = 0)
}
for (k in seq_along(.foot_lines)) {
  mtext(.pm(.foot_lines[k]), side = 1, outer = TRUE, cex = .fcex, col = "#455A64",
        line = 0.3 + (k - 1) * 1.3 * .fcex, padj = 0)
}

# legends (drawn by hand): Pathways, Links, then one colour bar per ring (+ its missing-value key)
if (.legend_on) {
  plot.new()
  plot.window(c(0, 1), c(0, 1), xaxs = "i", yaxs = "i")
  .pin <- par("pin")
  .xi <- function(v) v / .pin[1]
  .yi <- function(v) v / .pin[2]
  .bars <- Filter(function(t) isTRUE(t$legend), .tracks)
  .row_in <- strheight("Ag", units = "inches", cex = .lcex) * 2.0
  .wtxt <- .pin[1] - 0.42
  .wrapL <- function(s, cx) if (grepl(.pm_pat, s, perl = TRUE)) s else .wrap_in(s, cx, .wtxt)
  .rows <- function(v, f) sum(vapply(v, function(s) 1 + 0.6 * (length(.wrapL(s, .lcex * f)) - 1), 0))
  .barh <- 1.7
  .n_link <- length(link_leg_labels)
  # text rows at scale f (colour bars excluded); the bars take what is left (0.6-1.7 in each)
  .tneed <- function(f) {
    (1 + .rows(.sec_leg, f)) * .row_in * f +
      (if (.n_link) 0.2 + (1 + .rows(link_leg_labels, f)) * .row_in * f else 0) + 0.25 +
      sum(vapply(.bars, function(t) (1 + 0.85 * nzchar(t$note) + (length(t$sub) > 1) * (0.85 * length(t$sub) + 1)) * .row_in * f +
                   0.36 + 0.75 * .row_in * f + (if (nzchar(t$na_label)) .rows(t$na_label, f) * .row_in * f else 0), 0))
  }
  .avail <- .pin[2] - 0.2
  .nb <- length(.bars)
  .bfit <- function(f) if (.nb) (.avail - .tneed(f)) / .nb else Inf
  .f <- 1
  .fmin <- max(0.45, min(1, 5 / .lpt))
  while (.f > .fmin && (if (.nb) .bfit(.f) < 0.6 else .tneed(.f) > .avail)) .f <- max(.fmin, .f - 0.05)
  .bh <- if (.nb) max(0.45, min(.barh, .bfit(.f))) else 0
  if (.tneed(.f) + .nb * .bh > .avail + 0.15) .flag("legend")
  .lc <- .lcex * .f; .rh <- .row_in * .f
  .need <- function(f) .tneed(f) + .nb * .bh
  y <- 1 - .yi(max(0.1, (.pin[2] - .need(.f)) / 2))
  # one key; returns the y of the next row
  .key <- function(y, label, type, col, border = NA, lwd = 3) {
    ln <- .wrapL(label, .lc)
    nl <- length(ln)
    yc <- y - .yi((nl - 1) * 0.3 * .rh)
    if (type == "box") rect(.xi(0.06), yc - .yi(0.3 * .rh), .xi(0.25), yc + .yi(0.3 * .rh), col = col, border = border)
    else segments(.xi(0.06), yc, .xi(0.25), yc, col = col, lwd = lwd, lend = 1)
    text(.xi(0.33), yc, if (nl > 1) paste(ln, collapse = "\n") else .pm(label), adj = c(0, 0.5), cex = .lc)
    y - .yi(.rh * (1 + 0.6 * (nl - 1)))
  }
  .head <- function(y, s) text(.xi(0.06), y, .pm(s, TRUE), adj = c(0, 0.5), font = 2, cex = .lc)
  .head(y, "Pathways"); y <- y - .yi(.rh)
  for (k in seq_len(.n_sec)) y <- .key(y, .sec_leg[k], "box", sec_cols[k])
  if (.n_link) {
    y <- y - .yi(0.2)
    .head(y, "Links"); y <- y - .yi(.rh)
    for (k in seq_len(.n_link)) {
      y <- .key(y, link_leg_labels[k], "line", adjustcolor(link_leg_cols[k], link_leg_alpha[k]), lwd = link_leg_lwd[k])
    }
  }
  y <- y - .yi(0.25)
  for (.tr in .bars) {
    .head(y, .tr$title)
    y <- y - .yi(.rh)
    if (nzchar(.tr$note)) {
      text(.xi(0.06), y, .tr$note, adj = c(0, 0.5), cex = .lc * 0.9, col = "#607D8B")
      y <- y - .yi(.rh * 0.85)
    }
    if (length(.tr$sub) > 1) {
      for (s in .tr$sub) { text(.xi(0.06), y, .pm(s), adj = c(0, 0.5), cex = .lc * 0.95, col = "#37474F"); y <- y - .yi(.rh * 0.85) }
      text(.xi(0.06), y, "(outer → inner)", adj = c(0, 0.5), cex = .lc * 0.9, col = "#607D8B")
      y <- y - .yi(.rh)
    }
    y <- y - .yi(0.1)
    .colf <- colorRamp2(.tr$breaks, .tr$cols)
    vals <- seq(.tr$lo, .tr$hi, length.out = 61)
    x0 <- .xi(0.08); x1 <- .xi(0.25); y0 <- y - .yi(.bh)
    for (i in 1:60) rect(x0, y0 + (i - 1) * .yi(.bh) / 60, x1, y0 + i * .yi(.bh) / 60,
                         col = .colf((vals[i] + vals[i + 1]) / 2), border = NA)
    rect(x0, y0, x1, y, border = "#546E7A", lwd = 0.6)
    # evenly spaced ticks that always include both ends (and 0 on a diverging bar); as many as fit
    .lab_h <- strheight("0", units = "inches", cex = .lc * 0.9)
    .ntk <- max(2, min(7, floor(.bh / (1.9 * .lab_h)) + 1))
    tk <- .ticks(.tr$lo, .tr$hi, .ntk)
    ty <- y0 + (tk - .tr$lo) / (.tr$hi - .tr$lo) * .yi(.bh)
    segments(x1, ty, x1 + .xi(0.05), ty, col = "#546E7A", lwd = 0.6)
    tl <- .num_lab(tk)
    # values beyond an end are drawn at the end colour: that end reads ">= 3" / "<= -3"
    if (isTRUE(.tr$over_hi)) tl[length(tl)] <- paste0("≥ ", tl[length(tl)])
    if (isTRUE(.tr$over_lo)) tl[1] <- paste0("≤ ", tl[1])
    text(x1 + .xi(0.08), ty, tl, adj = c(0, 0.5), cex = .lc * 0.9)
    # the missing-value key sits right under its bar (one row gap, like the other keys)
    y <- y0 - .yi(max(0.5 * .lab_h, 0.12 * .rh) + 0.75 * .rh)
    if (nzchar(.tr$na_label)) {
      y <- .key(y, .tr$na_label, "box", .tr$na, "#90A4AE")
    }
    y <- y - .yi(0.2)
  }
}
while (dev.cur() > 1) dev.off()
if (length(.fit)) cat(sprintf("@@FIT:%s\n", paste(.fit, collapse = ",")))
cat("@@DONE\n")
'''


def keep_together(s: str, limit: int = 24) -> str:
    """Spaces inside a short bracket, e.g. "(p > 0.05)" or "(63 of 96)", become no-break spaces so
    the legend / footer wrap never splits it."""
    return re.sub(r"\([^()]{1,%d}\)" % limit, lambda m: m.group().replace(" ", "\u00a0"), s or "")


def _link_legend(li: dict) -> List[tuple]:
    """(text, colour, alpha, lwd) per legend key; texts come from circos_layout._link_texts.
    Lines: the plotted width at full colour (a pale hairline was hard to see); ribbons: a thick bar."""
    if li["style"] == "ribbon":
        lwd, alpha = 5.0, max(0.35, li["alpha"])
    else:
        lwd, alpha = max(2.0, li["width"]), 1.0
    return [(keep_together(t), c, alpha, lwd) for t, c in li.get("legend_entries") or []]


def build_script(layout: dict, fmt: str, purpose: str, preview_px: int = 1400) -> str:
    st = layout["style"]
    if fmt not in FORMATS:
        raise ValueError("format")
    W, H = float(st["width_in"]), float(st["height_in"])
    res = (preview_px / max(W, H)) if purpose == "preview" else st["dpi"]
    transparent = st["background"] == "transparent" and purpose != "preview"
    font = st["font_family"] if st["font_family"] in cl.FONTS else "Arial"
    n_sec = len(layout["sectors"])
    gap = float(st["gap_deg"])
    if gap * n_sec > 180:
        gap = 180.0 / n_sec
    ext = "tiff" if fmt == "tiff" else fmt
    pos = layout["positions"]
    sec_index = {s["id"]: i + 1 for i, s in enumerate(layout["sectors"])}
    h: List[str] = []
    a = h.append
    a(f".W <- {_r_num(W)}; .H <- {_r_num(H)}; .res <- {_r_num(res)}")
    a(f'.out_fmt <- {_r_str(fmt)}; .out_file <- file.path(.export_dir, {_r_str("circos." + ext)})')
    a(f'.page_col <- {_r_str("transparent" if transparent else "white")}')
    a(f".font <- {_r_str(font)}; .pdf_family <- {_r_str(_PDF_FAMILY[font])}")
    f = st["font"]
    a(f".pt_title <- {_r_num(f['title'])}; .pt_sector <- {_r_num(f['sector'])}; .pt_gene <- {_r_num(f['gene'])}; "
      f".pt_centre <- {_r_num(f['centre'])}; .pt_legend <- {_r_num(f['legend'])}; .pt_footer <- {_r_num(f['footer'])}")
    a(f".gap <- {_r_num(gap)}; .start <- {_r_num(st['start_deg'])}; .sec_h <- {_r_num(st['sector_ring_height'])}")
    a(f".legend_on <- {_r_bool(st['legend'] == 'right')}; .show_counts <- {_r_bool(layout['show_gene_counts'])}")
    a(f".show_title <- {_r_bool(layout.get('show_title', True))}; .ring_labels <- {_r_bool(st.get('ring_labels', True))}; "
      f".scale_text <- {_r_bool(st.get('scale_text', True))}")
    a(f".title <- {_r_str(layout['title'])}")
    a(f".centre <- {_r_str(layout['centre'])}")
    parts = layout.get("footer_parts")
    footer = FOOTER_SEP.join(keep_together(x) for x in parts) if parts else keep_together(layout["footer"])
    a(f".footer <- {_r_str(footer)}")
    a(f"sec_ids <- {_r_vec([s['id'] for s in layout['sectors']])}")
    a(f"sec_labels <- {_r_vec([s['label'] for s in layout['sectors']])}")
    a(f"sec_cols <- {_r_cols([s['colour'] for s in layout['sectors']])}")
    a(f"sec_n <- {_r_ints([s['n'] for s in layout['sectors']])}")
    a(f"pos_sector <- {_r_vec([pp['sector'] for pp in pos])}")
    a(f"pos_x <- {_r_ints([pp['x'] for pp in pos])}")
    a(f"pos_gene <- {_r_vec([pp['gene'] for pp in pos])}")
    # tracks
    a(".tracks <- list()")
    for t in layout["tracks"]:
        sc = t["scale_r"]
        ring = layout["ring_no"].get(t["id"], 3)
        title = f"Ring {ring}  {t['legend_title'] or t['label']}".rstrip()
        cols = t["columns_r"]
        sub = [f"{ring}.{j + 1}  {c['label']}" for j, c in enumerate(cols)] if len(cols) > 1 else []
        note = cl.p_note(t)
        vals = "list(" + ", ".join(_r_nums(c["values"]) for c in cols) + ")"
        border = t["cell_border"]
        a(f".tracks[[length(.tracks) + 1]] <- list(kind = {_r_str(t['kind'])}, h = {_r_num(t['ring_height'])}, "
          f"breaks = {_r_nums(sc['breaks'])}, cols = {_r_cols(sc['colours'])}, lo = {_r_num(sc['lo'])}, "
          f"hi = {_r_num(sc['hi'])}, over_hi = {_r_bool(sc.get('over_hi'))}, over_lo = {_r_bool(sc.get('over_lo'))}, na = {_r_col(t['na_colour'], cl.NA_COLOUR)}, "
          f"border = {_r_col(border) if border else 'NA'}, title = {_r_str(title)}, sub = {_r_vec(sub)}, "
          f"legend = {_r_bool(t['show_legend'])}, ring = {int(ring)}L, na_label = {_r_str(keep_together(t['na_label']))}, "
          f"note = {_r_str(note)}, "
          f"vals = {vals})")
    # links
    a(".links <- list()")
    leg = [x for li in layout["links"] for x in _link_legend(li)]
    # ribbons first, line layers on top (thin lines under thick ribbons were hard to follow)
    for li in sorted(layout["links"], key=lambda x: x["style"] != "ribbon"):
        items = li["items"]
        a(f".links[[length(.links) + 1]] <- list(style = {_r_str('line' if li['style'] == 'line' else 'ribbon')}, "
          f"alpha = {_r_num(li['alpha'])}, width = {_r_num(li['width'])}, "
          f"a = {_r_ints([i[0] + 1 for i in items])}, b = {_r_ints([i[1] + 1 for i in items])}, "
          f"col = {_r_cols([i[2] for i in items])})")
    a(f"link_leg_labels <- {_r_vec([x[0] for x in leg])}; link_leg_cols <- {_r_cols([x[1] for x in leg])}; "
      f"link_leg_alpha <- {_r_nums([x[2] for x in leg])}; link_leg_lwd <- {_r_nums([x[3] for x in leg])}")
    # sanity: every position's sector is a known sector
    assert all(pp["sector"] in sec_index for pp in pos)
    script = R_PREAMBLE + "\n".join(h) + "\n" + R_BODY
    script = "".join(ch if ord(ch) < 0x80 else "\\u%04x" % ord(ch) for ch in script)
    return script


# ── Render ──────────────────────────────────────────────────────────────────

def _first_error(text: str) -> str:
    for ln in (text or "").splitlines():
        s = ln.strip()
        if s.startswith("Error"):
            s = re.sub(r"^Error( in [^:]*)?:\s*", "", s)
            return s[:300] or "R stopped with an error."
    return "R stopped with an error."


def render(project: Any, fmt: str = "png", purpose: str = "preview", preview_px: Optional[int] = None) -> dict:
    out: Dict[str, Any] = {"ok": False, "format": fmt, "mime": MIME.get(fmt, ""), "b64": "", "file_name": "",
                           "summary": None, "warnings": []}
    if fmt not in FORMATS or purpose not in ("preview", "export"):
        out.update(error="Unknown format.", code="bad_request")
        return out
    if purpose == "preview" and fmt != "png":
        out.update(error="Previews are PNG.", code="bad_request")
        return out
    pv = cl._f(preview_px)
    px = 1400 if pv is None else int(min(2400, max(400, pv)))
    try:
        summary = cl.resolve(project, need_layout=True)
    except cl.LayoutError as e:
        out.update(error=str(e), code=e.code)
        return out
    layout = summary.pop("layout")
    out["summary"] = summary
    out["warnings"] = list(summary["warnings"])
    script = build_script(layout, fmt, purpose, px)
    res = r_bridge.run_r(r_bridge.RunRRequest(code=script, data_csv="", timeout_sec=120))
    log = ((res.get("stdout") or "") + "\n" + (res.get("stderr") or "")).strip()
    tail = "\n".join(log.splitlines()[-40:])
    m = re.search(r"@@GENEPT:([0-9.]+)", res.get("stdout") or "")
    if m and float(m.group(1)) < 5:
        w = f"Gene names are {float(m.group(1)):.1f} pt. Use a larger figure or fewer genes."
        if w not in out["warnings"]:
            out["warnings"].append(w)
    so = res.get("stdout") or ""
    if "@@RINGLAB:off" in so and RING_LABEL_WARNING not in out["warnings"]:
        out["warnings"].append(RING_LABEL_WARNING)
    if "@@CENTRE:off" in so and CENTRE_WARNING not in out["warnings"]:
        out["warnings"].append(CENTRE_WARNING)
    if "@@FIT:" in so and cl.FIT_WARNING not in out["warnings"] and \
            re.search(r"@@FIT:.*(pathway names|genes|legend)", so):
        out["warnings"].append(cl.FIT_WARNING)
    stderr = res.get("stderr") or ""
    if "R is not available" in stderr and not res.get("stdout"):
        out.update(error="R was not found on this computer.", code="no_r")
        return out
    if "timed out" in stderr and not res.get("success"):
        out.update(error="Drawing took too long and was stopped.", code="timeout", r_log=tail)
        return out
    if "@@ERROR:missing_package" in (res.get("stdout") or "") or "there is no package called" in stderr:
        out.update(error="The circlize package is not installed. Reopen the tool to install it.",
                   code="missing_package", r_log=tail)
        return out
    exports = res.get("exports") or []
    if not res.get("success") or len(exports) != 1:
        out.update(error="The figure could not be drawn: " + _first_error(stderr), code="r_failed", r_log=tail)
        return out
    out.update(ok=True, b64=exports[0]["b64"], file_name=safe_file_name(layout.get("name") or "", fmt))
    return out

#!/usr/bin/env python3
"""Make the MADE-UP example data the Circos plot tool opens with.

  python TauriApp/scripts/make_circos_example.py \
      --reactome <app data>/circos/genesets/reactome-7.4.1.tsv \
      --out TauriApp/src/components/circos/exampleData.json

Every number written here is invented by a seeded random generator: the
fold changes, adjusted p values, correlation coefficients and sample sizes
describe no experiment. Only the gene symbols and their Reactome pathway
memberships are real (public Reactome gene sets as distributed with
MSigDB 7.4, read from the engine's cache file for release 7.4.1: columns
pathway, name, genes with genes joined by "|").

The output has the shape of `CircosExample` in
src/components/circos/contract.ts (spec docs/design/circos-spec.md §9).
Same input + same SEED = the same file, byte for byte. Standard library only.
"""

import argparse
import csv
import json
import math
import random
import sys

SEED = 20261212

# Sectors in order (MSigDB gs_name, label on the figure). Labels that are not the
# Reactome name (spelling aside) are listed as "full names" in the figure legend.
PATHWAYS = [
    ("REACTOME_COLLAGEN_FORMATION", "Collagen formation"),
    ("REACTOME_SIGNALING_BY_TGF_BETA_RECEPTOR_COMPLEX", "TGF-beta receptor signalling"),
    ("REACTOME_INTERLEUKIN_10_SIGNALING", "IL-10 signalling"),
    ("REACTOME_TOLL_LIKE_RECEPTOR_CASCADES", "Toll-like receptor cascades"),
    ("REACTOME_INTERFERON_GAMMA_SIGNALING", "Interferon gamma signalling"),
    ("REACTOME_APOPTOSIS", "Apoptosis"),
    ("REACTOME_CELL_CYCLE_CHECKPOINTS", "Cell cycle checkpoints"),
]

# Genes of the made-up Genes table, in table order: (symbol, other symbols, theme).
# theme drives the invented values: "fib" (matrix / TGF-beta), "inf" (immune),
# "cyc" (cell cycle), "apo" (cell death), "none" (in none of the pathways above).
GENES = [
    ("COL6A1", "", "fib"), ("COL1A2", "", "fib"), ("COL5A2", "", "fib"), ("COL5A1", "", "fib"),
    ("COL6A2", "", "fib"), ("LOXL1", "", "fib"), ("LOXL2", "", "fib"), ("P4HA1", "", "fib"),
    ("PLOD2", "", "fib"), ("SERPINH1", "HSP47, CBP2", "fib"), ("PLOD1", "", "fib"), ("P4HA2", "", "fib"),
    ("CTSS", "", "inf"), ("CTSL", "", "fib"), ("PCOLCE", "", "fib"),
    ("TGFB1", "", "fib"), ("TGFBR1", "", "fib"), ("TGFBR2", "", "fib"), ("SMAD3", "", "fib"),
    ("SMAD7", "", "fib"), ("SMURF2", "", "fib"), ("SKIL", "", "fib"), ("JUNB", "", "fib"),
    ("PMEPA1", "", "fib"), ("MYC", "", "cyc"), ("UBE2D1", "", "apo"),
    ("IL10", "", "inf"), ("IL18", "IGIF", "inf"), ("IL1B", "", "inf"), ("CXCL8", "IL8", "inf"),
    ("CCL4", "MIP1B", "inf"), ("CCL20", "", "inf"), ("PTGS2", "COX2", "inf"), ("TIMP1", "", "fib"),
    ("PTAFR", "", "inf"), ("STAT3", "", "inf"), ("JAK1", "", "inf"), ("TNF", "TNFA", "inf"),
    ("IL1A", "", "inf"), ("IL1RN", "", "inf"),
    ("TICAM1", "", "inf"), ("TLR5", "", "inf"), ("CD14", "", "inf"), ("LY96", "MD2", "inf"), ("IRAK4", "", "inf"),
    ("IRF7", "", "inf"), ("IRF3", "", "inf"), ("CASP8", "", "apo"), ("HMGB1", "", "apo"), ("SOCS1", "", "inf"),
    ("S100A8", "", "inf"), ("S100A9", "", "inf"), ("LBP", "", "inf"), ("NFKBIA", "", "inf"), ("MAPK3", "ERK1", "inf"),
    ("STAT1", "", "inf"), ("IRF1", "", "inf"), ("GBP1", "", "inf"), ("GBP5", "", "inf"), ("HLA-E", "", "inf"),
    ("B2M", "", "inf"), ("GBP2", "", "inf"), ("OAS2", "", "inf"), ("SOCS3", "", "inf"), ("TRIM22", "", "fib"),
    ("IRF5", "", "inf"),
    ("BCL2", "", "apo"), ("BAX", "", "apo"), ("CASP3", "", "apo"), ("CASP9", "", "apo"), ("BIRC2", "", "apo"),
    ("FADD", "", "apo"), ("TP53", "", "cyc"), ("CDKN2A", "", "cyc"), ("YWHAZ", "", "cyc"), ("GSDMD", "", "apo"),
    ("BID", "", "apo"), ("CYCS", "", "apo"),
    ("CCNB1", "", "cyc"), ("CDK1", "CDC2", "cyc"), ("CHEK1", "", "cyc"), ("BUB1", "", "cyc"), ("MAD2L1", "", "cyc"),
    ("CDC20", "", "cyc"), ("AURKB", "", "cyc"), ("MCM2", "", "cyc"), ("PSMB8", "", "inf"), ("CCNA2", "", "cyc"),
    ("TNFAIP3", "", "none"), ("FOSB", "", "none"), ("ZFP36", "", "none"), ("DUSP1", "", "none"), ("ATF3", "", "none"),
    ("KLF4", "", "none"), ("NR4A1", "", "none"), ("HSPA1A", "", "none"),
]

# Genes that do NOT pass the default filter (|log2 FC| >= 1 and p-adj <= 0.01): a small
# fold change or a large p-adj. Chosen so every pathway keeps 5-14 genes on the ring.
NOT_PASSING = {"COL6A2", "P4HA1", "PCOLCE", "TGFBR1", "SKIL", "MYC", "CCL20", "IL1RN", "IRAK4", "LBP",
               "NFKBIA", "IRF3", "OAS2", "GBP2", "CASP9", "BID", "CYCS", "MCM2", "YWHAZ", "HSPA1A",
               "KLF4", "NR4A1", "STAT1", "BIRC2", "CHEK1", "MAPK3", "S100A9", "GBP5", "CCNA2", "BAX", "TRIM22",
               "AURKB", "B2M"}

# Direction of change per theme: probability that a gene is up in the treated group.
P_UP = {"fib": 0.85, "inf": 0.8, "apo": 0.5, "cyc": 0.15, "none": 0.6}

SCORES = ["Score A", "Score B", "Score C", "Total score"]
# How strongly each score follows the two invented gene programmes (matrix, immune).
LOADINGS = {"Score A": (0.62, 0.05), "Score B": (0.05, 0.55), "Score C": (0.25, 0.2), "Total score": (0.4, 0.35)}
THEME_PROGRAMME = {"fib": (1.0, 0.15), "inf": (0.15, 1.0), "apo": (0.3, 0.4), "cyc": (-0.35, 0.1), "none": (0.1, 0.1)}
N_SAMPLES = (20, 20)           # treated, control: invented
REPORTED = 0.8                 # share of genes with a correlation reported per score


def read_reactome(path):
    sets, names = {}, {}
    with open(path, encoding="utf-8") as f:
        for r in csv.DictReader(f, delimiter="\t"):
            sets[r["pathway"]] = set(x for x in r["genes"].split("|") if x)
            names[r["pathway"]] = r["name"] or r["pathway"]
    return sets, names


def fmt_p(p):
    if p < 0.001:
        return "<0.001"
    return f"{p:.2g}" if p >= 0.01 else f"{p:.1e}" if p < 0.0001 else f"{p:.4f}".rstrip("0")


def fmt_padj(p):
    return f"{p:.2e}" if p < 0.001 else f"{p:.4f}".rstrip("0").rstrip(".")


def corr_p(r, n):
    """Two-sided p for a Pearson r with n samples (Fisher z, normal approximation)."""
    z = math.atanh(max(-0.999, min(0.999, r))) * math.sqrt(n - 3)
    return math.erfc(abs(z) / math.sqrt(2))


def dumps(obj):
    """JSON with one table row per line (readable diffs)."""
    lines = ["{"]
    keys = list(obj)
    for i, k in enumerate(keys):
        v = obj[k]
        comma = "," if i < len(keys) - 1 else ""
        if isinstance(v, list) and v and isinstance(v[0], list):
            rows = [" " * 4 + json.dumps(r, ensure_ascii=False) for r in v]
            lines.append(f"  {json.dumps(k)}: [\n" + ",\n".join(rows) + f"\n  ]{comma}")
        else:
            lines.append(f"  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}{comma}")
    lines.append("}")
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reactome", required=True, help="reactome-7.4.1.tsv (pathway, name, genes)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    sets, names = read_reactome(a.reactome)
    for gs, _ in PATHWAYS:
        if gs not in sets:
            sys.exit(f"{gs} is not in {a.reactome}")
    rng = random.Random(SEED)
    n_total = sum(N_SAMPLES)

    genes_rows = []
    for sym, other, theme in GENES:
        up = rng.random() < P_UP[theme]
        sign = 1 if up else -1
        if sym in NOT_PASSING:
            if rng.random() < 0.5:
                lfc, padj = rng.uniform(0.15, 0.95), rng.uniform(0.0005, 0.2)
            else:
                lfc, padj = rng.uniform(1.05, 2.2), rng.uniform(0.012, 0.25)
        else:
            lfc, padj = rng.uniform(1.05, 3.9), 10 ** rng.uniform(-6.5, -2.1)
        row = [sym, other, f"{sign * lfc:.3f}", fmt_padj(padj)]
        f1, f2 = THEME_PROGRAMME[theme]
        u = rng.uniform(0.45, 1.0)
        for s in SCORES:
            if rng.random() > REPORTED:
                row += ["", ""]
                continue
            l1, l2 = LOADINGS[s]
            r = sign * u * (l1 * f1 + l2 * f2) + rng.gauss(0, 0.13)
            r = max(-0.74, min(0.74, r))
            row += [f"{r:.3f}", fmt_p(corr_p(r, n_total))]
        genes_rows.append(row)

    pathway_rows = []
    for gs, _ in PATHWAYS:
        for sym, _, _ in GENES:
            if sym in sets[gs]:
                pathway_rows.append([sym, names[gs]])

    out = {
        "_about": ("MADE-UP example data: every value is invented by "
                   "TauriApp/scripts/make_circos_example.py (seed %d) and describes no experiment. Gene symbols and "
                   "their pathway memberships are public Reactome gene sets (MSigDB 7.4). Do not edit by hand." % SEED),
        "name": "Example circos plot",
        "title": "Example with made-up data: pathways, genes, expression change and score correlations",
        "groups": [{"name": "Treated", "n": N_SAMPLES[0]}, {"name": "control", "n": N_SAMPLES[1]}],
        "centre": "{comparison}\n{samples}\n{genes} genes · {pathways} pathways",
        "log2fc_label": "log2 FC (treated vs control)",
        "scores_label": "Correlation with score (r)",
        "pathway_source": "Reactome via MSigDB 7.4",
        "scores": SCORES,
        "genes": genes_rows,
        "pathways": pathway_rows,
        "sector_labels": [[names[gs], label] for gs, label in PATHWAYS],
    }
    with open(a.out, "w", encoding="utf-8", newline="\n") as f:
        f.write(dumps(out))
    print(f"{len(genes_rows)} genes, {len(pathway_rows)} gene-pathway rows -> {a.out}")


if __name__ == "__main__":
    main()

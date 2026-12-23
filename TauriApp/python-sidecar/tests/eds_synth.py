"""Synthetic QuantStudio-style .eds files for tests and the engine smoke test.

Standard library only (scripts/smoke-engine.py runs it on bare CI pythons).
Everything here is made up: genes like REF / GENE_A, samples S1, S2, ...
Not a test module itself (no test_ prefix).

    data = make_eds_bytes({"A1": dict(gene="REF", sample="S1", ct0=18.0, tm=82.0), ...})
    text = make_platemap_text({"A1": dict(gene="REF", sample="S1"), ...})

Per-well keys (all optional): gene, sample, ct0 (sigmoid midpoint; None =
no amplification), top (plateau dRn, 4.0), s (sigmoid steepness, 1.6),
base (Rn baseline, 0.9), slope (baseline drift per cycle, 0.002),
drift (an extra linear rise per cycle after cycle 15 — a non-exponential
drifter), rox (ROX level, 1e5), rox_step ((cycle, factor): ROX and the
reporter jump by `factor` from that cycle on), tm (melt product Tm; None =
no product), tm2 / h2 (a second, primer-dimer-like peak), h (melt peak
height), temp_offset (added to every temperature of the well).
"""

from __future__ import annotations

import io
import json
import math
import random
import zipfile
from typing import Dict, Optional, Sequence, Tuple

ROWS = "ABCDEFGHIJKLMNOP"


def _amp(c: int, w: dict) -> float:
    base = w.get("base", 0.9)
    slope = w.get("slope", 0.002)
    v = base + slope * c
    c0 = w.get("ct0")
    if c0 is not None:
        v += w.get("top", 4.0) / (1 + math.exp(-(c - c0) / w.get("s", 1.6)))
    if w.get("drift"):
        v += w["drift"] * max(0, c - 15)
    return v


def _melt(T: float, w: dict) -> float:
    v = 20000.0 * (1 - (T - 60) / 50)
    if w.get("tm") is not None:
        v += w.get("h", 30000.0) / (1 + math.exp((T - w["tm"]) / 0.8))
    if w.get("tm2") is not None:
        v += w.get("h2", 12000.0) / (1 + math.exp((T - w["tm2"]) / 0.8))
    return v


def _setting(name: str, typ: str, value) -> str:
    tag = {"Boolean": "BooleanValue", "Integer": "IntValue", "Double": "DoubleValue", "String": "StringValue"}[typ]
    if typ == "Boolean":
        value = "true" if value else "false"
    return (f"<JaxbSettingValue><Name>{name}</Name><JaxbValueItem type=\"{typ}\"><{tag}>{value}</{tag}>"
            f"</JaxbValueItem></JaxbSettingValue>")


def analysis_protocol_xml(auto_ct: bool = True, threshold: float = 0.2, auto_baseline: bool = True,
                          baseline: Tuple[int, int] = (3, 15), smoothing: bool = True,
                          data_select: Optional[Tuple[int, int, int, int]] = (2, 2, 1, 3)) -> str:
    """data_select = (StageNum, StepNum, PointNum, MeltStageNum) or None."""
    pre = "com.apldbio.sds.platform.core.analysis."
    parts = ["<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><JaxbAnalysisProtocol><Name>unnamed</Name>"]
    parts.append(f"<JaxbAnalysisSettings><Type>{pre}IAlgorithmSelectSettings</Type>"
                 f"{_setting('AlgorithmName', 'String', 'default')}</JaxbAnalysisSettings>")
    parts.append(f"<JaxbAnalysisSettings><Type>{pre}ISignalSmoothingSettings</Type>"
                 f"{_setting('SignalSmoothing', 'Boolean', smoothing)}</JaxbAnalysisSettings>")
    parts.append(f"<JaxbAnalysisSettings><Type>{pre}IDetectorSettings</Type>"
                 f"{_setting('Threshold', 'Double', threshold)}{_setting('AutoBaseline', 'Boolean', auto_baseline)}"
                 f"{_setting('BaselineStart', 'Integer', baseline[0])}"
                 f"{_setting('ObjectName', 'String', 'AnalysisProtocol.DEFAULT_SETTINGS')}"
                 f"{_setting('BaselineStop', 'Integer', baseline[1])}{_setting('AutoCt', 'Boolean', auto_ct)}"
                 f"</JaxbAnalysisSettings>")
    if data_select is not None:
        st, sp, pt, ms = data_select
        parts.append(f"<JaxbAnalysisSettings><Type>{pre}IDataSelectSettings</Type>"
                     f"{_setting('StepNum', 'Integer', sp)}{_setting('StageNum', 'Integer', st)}"
                     f"{_setting('MeltStageNum', 'Integer', ms)}{_setting('PointNum', 'Integer', pt)}"
                     f"</JaxbAnalysisSettings>")
    parts.append("<AnalysisSetting><Type>NHC</Type><SettingValue><Name>enabled</Name><Type>Boolean</Type>"
                 "<BooleanValue>true</BooleanValue></SettingValue><SettingValue><Name>criteria</Name><Type>String</Type>"
                 "<StringValue>LESS_THAN 35.0</StringValue></SettingValue></AnalysisSetting>")
    parts.append("</JaxbAnalysisProtocol>")
    return "".join(parts)


def plate_setup_xml(plate: Tuple[int, int], names: Optional[Dict[int, Tuple[str, str]]] = None,
                    passive: str = "ROX", reporter: str = "SYBR", omitted: Sequence[int] = (),
                    multiplex_well: Optional[int] = None) -> str:
    """names: index -> (target, sample); None = every well "Target 1" / "Sample 1"."""
    nr, nc = plate
    nw = nr * nc
    s, d = [], []
    for i in range(nw):
        if names is not None and i not in names:
            continue          # a real setup leaves unused wells empty
        tgt, smp = names[i] if names is not None else ("Target 1", "Sample 1")
        s.append(f"<FeatureValue><Index>{i}</Index><FeatureItem><Sample><Name>{smp}</Name></Sample></FeatureItem></FeatureValue>")
        det = (f"<DetectorTask><Task>UNKNOWN</Task><Detector><Name>{tgt}</Name><Reporter>{reporter}</Reporter>"
               f"<Quencher>None</Quencher></Detector></DetectorTask>")
        if multiplex_well == i:
            det += ("<DetectorTask><Task>UNKNOWN</Task><Detector><Name>Second</Name><Reporter>VIC</Reporter>"
                    "<Quencher>None</Quencher></Detector></DetectorTask>")
        d.append(f"<FeatureValue><Index>{i}</Index><FeatureItem><DetectorTaskList>{det}</DetectorTaskList>"
                 f"</FeatureItem></FeatureValue>")
    wells = "".join(f"<Well><Index>{i}</Index><IsOmit>{'true' if i in omitted else 'false'}</IsOmit></Well>"
                    for i in range(nw))
    return (f"<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><Plate><Rows>{nr}</Rows><Columns>{nc}</Columns>"
            f"<PlateKind><Type>TYPE_{nr}X{nc}</Type></PlateKind>"
            f"<FeatureMap><Feature><Id>sample</Id></Feature>{''.join(s)}</FeatureMap>"
            f"<FeatureMap><Feature><Id>detector-task</Id></Feature>{''.join(d)}</FeatureMap>"
            f"<Wells>{wells}</Wells><PassiveReferenceDye>{passive}</PassiveReferenceDye></Plate>")


def analysis_result_txt(plate: Tuple[int, int], vendor_ct: Dict[str, Optional[float]], cycles: int = 40,
                        wells: Optional[Dict[str, dict]] = None) -> str:
    """An analysis_result.txt in the documented Design & Analysis v1 layout:
    0-based Well; Ct "Undetermined" (None) or the number of cycles (float
    cycles) for undetermined; Rn / Delta Rn continuation rows."""
    nr, nc = plate
    lines = ["Session Name\t",
             "Well\tSample Name\tDetector\tTask\tCt\tAvg Ct\tCt SD\tDelta Ct\tQty\tAvg Qty\tQty SD\tAmp Status"]
    for i in range(nr * nc):
        name = f"{ROWS[i // nc]}{i % nc + 1}"
        if name not in vendor_ct:
            continue
        ct = vendor_ct[name]
        w = (wells or {}).get(name, {})
        if ct is None:
            cts, amp = "Undetermined", "-1"
        elif ct == "max":
            cts, amp = f"{float(cycles):.1f}", "-1"
        else:
            cts, amp = f"{ct:.3f}", "1"
        lines.append(f"{i}\t{w.get('sample', 'Sample 1')}\t{w.get('gene', 'Target 1')}\tTarget\t{cts}\t\t\t\t\t\t\t{amp}")
        lines.append("Rn values\t" + "\t".join("1.0" for _ in range(cycles)))
        lines.append("Delta Rn values\t" + "\t".join("0.0" for _ in range(cycles)))
    return "\n".join(lines) + "\n"


def make_eds_bytes(wells: Dict[str, dict], plate: Tuple[int, int] = (8, 12), cycles: int = 40,
                   melt_points: int = 120, seed: int = 1, noise: float = 0.002, dialect: str = "sds1",
                   final_analysis: bool = False, vendor_ct: Optional[Dict[str, Optional[float]]] = None,
                   extra_members: Optional[Dict[str, bytes]] = None, placeholder: bool = True,
                   dye_order: Tuple[str, str] = ("ROX", "SYBR"), stages: Tuple[int, int] = (2, 3),
                   data_select: bool = True, auto_ct: bool = True, auto_baseline: bool = True,
                   threshold: float = 0.2, baseline: Tuple[int, int] = (3, 15), passive: str = "ROX",
                   omitted_in_file: Sequence[str] = (), multiplex_well: Optional[str] = None,
                   melt: bool = True) -> bytes:
    """A QuantStudio-style .eds (zip). dialect "sds1" is the readable SDS v1
    XML layout; "json2" (Design & Analysis 2) and "sds7500" only carry the
    member names that identify those layouts. placeholder=False puts the
    wells' gene/sample names into plate_setup.xml."""
    rnd = random.Random(seed)
    nr, nc = plate
    nw = nr * nc
    names = [f"{ROWS[i // nc]}{i % nc + 1}" for i in range(nw)]
    buf = io.BytesIO()
    if dialect == "json2":
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
            z.writestr("Manifest.mf", "Specification-Version: 2.0.0\n")
            z.writestr("summary.json", json.dumps({"instrumentType": "QS7PRO"}))
            z.writestr("primary/multicomponent_data.json", json.dumps({"wellData": []}))
            z.writestr("setup/plate_setup.json", json.dumps({"wells": []}))
        return buf.getvalue()
    if dialect == "sds7500":
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
            z.writestr("apldbio/sds/plate_setup.xml", plate_setup_xml(plate))
            z.writestr("apldbio/sds/multicomponent_data.txt", "WELL\tCYCLE\tDYE\tMSE\tSIGNAL\n0\t0\tSYBR\t0\t1.0\n")
        return buf.getvalue()

    amp_stage, melt_stage = stages
    npts = cycles + (melt_points if melt else 0)
    temps_melt = [60.0 + 35.0 * k / (melt_points - 1) for k in range(melt_points)] if melt else []
    sig, temps = [], []
    for i in range(nw):
        w = wells.get(names[i], {})
        rox_level = w.get("rox", 100000.0)
        step = w.get("rox_step")
        rox, sy = [], []
        for c in range(1, cycles + 1):
            f = step[1] if step and c >= step[0] else 1.0
            r = rox_level * f * (1 + rnd.gauss(0, 0.002))
            rox.append(r)
            sy.append((_amp(c, w) + rnd.gauss(0, noise)) * r)
        if melt:
            rox += [0.0] * melt_points
            sy += [_melt(T, w) + rnd.gauss(0, 30) for T in temps_melt]
        sig.append((rox, sy))
        off = w.get("temp_offset", 0.0)
        temps += [60.4 + off] * cycles + [t + off for t in temps_melt]
    cps = [f"[Stg:{amp_stage} Cyc:{c} Stp:2 Pt:1]" for c in range(1, cycles + 1)]
    cps += [f"[Stg:{melt_stage} Cyc:1 Stp:3 Pt:{p}]" for p in range(1, melt_points + 1)] if melt else []
    x = io.StringIO()
    x.write(f"<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<MulticomponentData><WellCount>{nw}</WellCount>"
            f"<CycleCount>{npts}</CycleCount>")
    x.write(f"<TCStageFlags>{json.dumps([amp_stage] * cycles + ([melt_stage] * melt_points if melt else []))}</TCStageFlags>")
    x.write(f"<CollectionPoints>[{','.join(cps)}]</CollectionPoints>")
    x.write(f"<SampleTemperatures>{' '.join(f'{t:.4f}' for t in temps)}</SampleTemperatures>")
    dyes = list(dye_order)
    for i in range(nw):
        x.write(f'<DyeData WellIndex="{i}"><DyeList>[{",".join(dyes)}]</DyeList></DyeData>')
    for i, (rox, sy) in enumerate(sig):
        by = {"ROX": rox, "SYBR": sy}
        x.write(f'<SignalData WellIndex="{i}">' + "".join(
            f'<CycleData>[{",".join(f"{v:.2f}" for v in by[d])}]</CycleData>' for d in dyes) + "</SignalData>")
    x.write("</MulticomponentData>")

    setup_names = None
    if not placeholder:
        setup_names = {i: (wells[n]["gene"], wells[n]["sample"]) for i, n in enumerate(names)
                       if n in wells and wells[n].get("gene") and wells[n].get("sample")}
    om = [names.index(w) for w in omitted_in_file]
    mp = names.index(multiplex_well) if multiplex_well else None
    ds = (amp_stage, 2, 1, melt_stage) if data_select else None
    exp = (f"<Experiment><Name>synthetic</Name><RunState>COMPLETE</RunState>"
           f"<FinalAnalysisCompleted>{'true' if final_analysis or vendor_ct else 'false'}</FinalAnalysisCompleted>"
           f"<RunStartTime>1700000000000</RunStartTime><RunEndTime>1700003600000</RunEndTime>"
           f"<ChemistryType>SYBR_GREEN</ChemistryType><PlateTypeID>TYPE_{nr}X{nc}</PlateTypeID>"
           f"<BlockTypeID>20</BlockTypeID></Experiment>")
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        z.writestr("apldbio/sds/Manifest.mf",
                   "Implementation-Title: QuantStudio 3 and 5 Software\nSpecification-Version: 1.3.2\n")
        z.writestr("apldbio/sds/experiment.xml", exp)
        z.writestr("apldbio/sds/plate_setup.xml", plate_setup_xml(plate, setup_names, passive=passive, omitted=om,
                                                                   multiplex_well=mp))
        z.writestr("apldbio/sds/analysis_protocol.xml",
                   analysis_protocol_xml(auto_ct=auto_ct, threshold=threshold, auto_baseline=auto_baseline,
                                         baseline=baseline, data_select=ds))
        z.writestr("apldbio/sds/multicomponentdata.xml", x.getvalue())
        if vendor_ct is not None:
            z.writestr("apldbio/sds/analysis_result.txt", analysis_result_txt(plate, vendor_ct, cycles, wells))
        for k, v in (extra_members or {}).items():
            z.writestr(k, v)
    return buf.getvalue()


def make_platemap_text(wells: Dict[str, dict]) -> str:
    """A plate map like the OT-2 Config Builder writes: '#' comment lines,
    then Cell Position / Gene / Sample."""
    lines = ["# Synthetic plate map", "# Layout: test", "Cell Position\tGene\tSample"]
    for name, w in wells.items():
        if w.get("gene") and w.get("sample"):
            lines.append(f"{name}\t{w['gene']}\t{w['sample']}")
    return "\n".join(lines) + "\n"


def standard_wells(genes=(("REF", 18.0, 82.0), ("GENE_A", 24.0, 85.0), ("GENE_B", None, None)),
                   samples=("S1", "S2"), reps: int = 3, shift: float = 2.0) -> Dict[str, dict]:
    """genes in columns 1.., samples x replicates down the rows; each later
    sample amplifies `shift` cycles later."""
    out = {}
    for r, smp in enumerate(samples):
        for k, (g, c0, tm) in enumerate(genes):
            for rep in range(reps):
                out[f"{ROWS[r * reps + rep]}{k + 1}"] = dict(gene=g, sample=smp,
                                                              ct0=None if c0 is None else c0 + shift * r, tm=tm)
    return out


if __name__ == "__main__":   # write a demo pair: python eds_synth.py out_qpcr.eds out_platemap.txt
    import sys
    w = standard_wells()
    with open(sys.argv[1], "wb") as fh:
        fh.write(make_eds_bytes(w))
    with open(sys.argv[2], "w") as fh:
        fh.write(make_platemap_text(w))

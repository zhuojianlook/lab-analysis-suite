import { describe, expect, it } from "vitest";
import type { SvgIconComponent } from "@mui/icons-material";
import { navGroups, type NavItem } from "../../layout/NavSidebar";
// The source text, rather than importing the whole app into a node test.
import appShellSrc from "../../layout/AppShell.tsx?raw";

const icon = (() => null) as unknown as SvgIconComponent;
const item = (id: string, group: string, extra: Partial<NavItem> = {}): NavItem => ({ id, label: id, group, icon, ...extra });

describe("nav order with sub-items", () => {
  const items: NavItem[] = [
    item("qpcr", "Assays"), item("rnaseq", "Sequencing"), item("graph", "Tools"), item("platemap", "Tools"), item("figures", "Tools"),
    item("circos", "Tools", { parent: "graph", subgroup: "Special graphs" }),
  ];

  it("a child follows its parent, with the sub-group caption once; shortcuts keep the array index", () => {
    const tools = navGroups(items).find((g) => g.group === "Tools")!;
    expect(tools.rows.map((r) => [r.item.id, r.index, r.child, r.caption ?? null])).toEqual([
      ["graph", 2, false, null],
      ["circos", 5, true, "Special graphs"],
      ["platemap", 3, false, null],
      ["figures", 4, false, null],
    ]);
    expect(navGroups(items).map((g) => g.group)).toEqual(["Assays", "Sequencing", "Tools"]);
  });

  it("two children of one sub-group show the caption once; a child whose parent is missing is a normal item", () => {
    const more = [...items, item("chord", "Tools", { parent: "graph", subgroup: "Special graphs" }), item("orphan", "Tools", { parent: "nope" })];
    const rows = navGroups(more).find((g) => g.group === "Tools")!.rows;
    expect(rows.filter((r) => r.caption).map((r) => r.item.id)).toEqual(["circos"]);
    expect(rows.map((r) => r.item.id)).toEqual(["graph", "circos", "chord", "platemap", "figures", "orphan"]);
    expect(rows.find((r) => r.item.id === "orphan")?.child).toBe(false);
  });
});

describe("TOOLS in AppShell", () => {
  const src: string = appShellSrc;
  const block = src.slice(src.indexOf("export const TOOLS"), src.indexOf("];", src.indexOf("export const TOOLS")));
  const ids = [...block.matchAll(/\bid: "([a-z]+)"/g)].map((m) => m[1]);

  it("⌘7/8/9 stay Graphs / Plate Mapper / Figures; circos is last, under Graphs", () => {
    expect(ids.slice(6, 9)).toEqual(["graph", "platemap", "figures"]);
    expect(ids[ids.length - 1]).toBe("circos");
    expect(block).toMatch(/id: "circos", label: "Circos plot", group: "Tools", parent: "graph", subgroup: "Special graphs"/);
    expect(block).toMatch(/<RPackageGate tab="circos"><CircosView \/><\/RPackageGate>/);
  });
});

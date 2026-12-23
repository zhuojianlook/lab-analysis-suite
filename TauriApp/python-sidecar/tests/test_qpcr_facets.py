"""Panel-per-gene figure: an x axis under every panel, and a height that can
grow to fit the panels (synthetic names only)."""
from qpcr import PlotRequest, _drop_common_prefix, _facet_layout, _facet_layout_fit, _facet_wrap_r

GENES = [f"GENE{i}" for i in range(11)]
SAMPLES = [f"LAB_20240101_S{i}" for i in range(8)]


def _body(**kw):
    base = dict(gene_order=GENES, sample_order=SAMPLES, layout="faceted", width=1200, height=800, dpi=150)
    base.update(kw)
    return PlotRequest(**base)


def test_every_panel_gets_an_x_axis():
    r = _facet_wrap_r(4)
    assert 'axes="all_x"' in r and 'axis.labels="all_x"' in r and 'scales="free_y"' in r
    # older ggplot2 (no `axes`): free x scales give each panel its own axis
    assert 'scales="free"' in r and 'packageVersion("ggplot2") >= "3.5.0"' in r


def test_fixed_height_is_kept():
    fl = _facet_layout_fit(11, SAMPLES, _body(), n_levels=9)
    assert fl["height"] == 800


def test_auto_height_grows_for_brackets_keeps_columns_and_is_capped():
    fixed = _facet_layout(11, SAMPLES, _body(), 9)
    fl = _facet_layout_fit(11, SAMPLES, _body(auto_height=True), n_levels=9)
    assert 800 < fl["height"] <= 1600                 # at most twice the height asked for
    assert fl["ncol"] == fixed["ncol"]                # rows grow; the grid is not reshuffled
    assert fl["panel_h"] > fixed["panel_h"]


def test_auto_height_never_shrinks():
    fl = _facet_layout_fit(2, SAMPLES[:2], _body(gene_order=GENES[:2], sample_order=SAMPLES[:2], auto_height=True, height=1500), 0)
    assert fl["height"] == 1500


def test_auto_height_stays_when_panels_are_comfortable():
    fl = _facet_layout_fit(2, SAMPLES[:3], _body(gene_order=GENES[:2], sample_order=SAMPLES[:3], auto_height=True), 1)
    assert fl["height"] == 800


def test_common_prefix_is_dropped_only_when_safe():
    assert _drop_common_prefix(["LAB_20240101_P0", "LAB_20240101_P1", "LAB_20240101_SF"]) == ["P0", "P1", "SF"]
    assert _drop_common_prefix(["Ctrl", "Treat"]) == ["Ctrl", "Treat"]          # nothing shared
    assert _drop_common_prefix(["AB_1", "AB_2"]) == ["AB_1", "AB_2"]            # too short a start to drop
    assert _drop_common_prefix(["Sample_A", "Sample_"]) == ["Sample_A", "Sample_"]  # one would be empty
    assert _drop_common_prefix(["Only_one"]) == ["Only_one"]


def test_long_shared_names_are_shown_without_their_start():
    fl = _facet_layout(11, SAMPLES, _body(sample_labels=True), 2)
    assert fl["legend"]["xl"] == [f"S{i}" for i in range(8)]


def test_never_cuts_inside_a_number_or_date():
    assert _drop_common_prefix(["TGFb_0.1ng", "TGFb_0.5ng", "TGFb_0.25ng"]) == ["0.1ng", "0.5ng", "0.25ng"]
    assert _drop_common_prefix(["Dose 0.5", "Dose 0.75"]) == ["0.5", "0.75"]
    assert _drop_common_prefix(["Treated 0.5", "Treated 0.75"]) == ["0.5", "0.75"]
    assert _drop_common_prefix(["2024-10-01_A", "2024-10-02_B"]) == ["2024-10-01_A", "2024-10-02_B"]
    assert _drop_common_prefix(["Run-A_x1", "Run-A_x2"]) == ["x1", "x2"]


def test_columns_are_chosen_freely_without_auto_height():
    # 3 genes, 8 long-named samples, names on: the legend options each pick
    # their own grid (a pinned column count once left ~75 px tall panels here)
    b = _body(gene_order=GENES[:3], sample_labels=True)
    fl = _facet_layout(3, SAMPLES, b, 3)
    assert fl["panel_h"] >= 150 and not fl["legend"]["ang"]


def test_auto_height_keeps_the_text_size():
    for kw in (dict(), dict(sample_labels=True), dict(dpi=300, width=1600)):
        fixed = _facet_layout(11, SAMPLES, _body(**kw), 9)
        fl = _facet_layout_fit(11, SAMPLES, _body(auto_height=True, **kw), n_levels=9)
        assert fl["fs"] == fixed["fs"]
        assert fl["panel_h"] >= fixed["panel_h"] and fl["panel_w"] >= 0.6 * fixed["panel_w"]


def test_long_names_without_a_shared_start_do_not_make_one_long_row():
    names = [f"S{i}_long_condition_name_here" for i in range(8)]
    for kw in (dict(), dict(auto_height=True), dict(dpi=300, auto_height=True)):
        fl = _facet_layout_fit(11, names, _body(sample_order=names, sample_labels=True, **kw), 2)
        assert fl["nrow"] > 1 and fl["panel_w"] / fl["panel_h"] >= 0.35


def test_names_that_cannot_be_drawn_are_left_to_the_legend():
    names = [f"Condition_{c}_{i}" for i in range(24) for c in "AB"][:40]
    fl = _facet_layout(11, names, _body(sample_order=names, sample_labels=True, width=600, height=400), 0)
    assert fl["names_hidden"] and fl["legend"]["xl"] is None


def test_short_names_stay_horizontal_with_room_between_them():
    for h in (800, 850, 1600):
        fl = _facet_layout(11, SAMPLES, _body(sample_labels=True, height=h), 1)
        assert fl["legend"]["xl"] == [f"S{i}" for i in range(8)] and not fl["legend"]["ang"]


def test_auto_height_never_makes_slivers_or_a_single_long_row():
    names = ["Control", "Treated", "Vehicle", "Mock", "Drug A", "Drug B", "Drug C", "Drug D"]
    b = _body(gene_order=GENES[:8], sample_order=names, sample_labels=True, auto_height=True, width=900, height=1400)
    fl = _facet_layout_fit(8, names, b, 7)
    assert 2 <= fl["ncol"] <= 4 and fl["panel_w"] / fl["panel_h"] >= 0.35


def test_a_column_count_that_cannot_fit_is_refused():
    from qpcr import _choose_grid
    assert _choose_grid(8, 300, 200, 8, 20, 10, 40, 10, 10, ncol_only=1) is None


def test_auto_height_never_hides_names_that_fit_at_the_asked_size():
    for names, kw in (
        ([f"P{i}" for i in range(12)], dict(width=1600, height=1200)),
        (["Passage 0", "Passage 1", "Passage 2", "Passage 3", "Passage 4", "Passage 5", "Passage 6", "Serum-free"], dict()),
        (SAMPLES, dict(width=900, height=1400)),
    ):
        for lv in (0, 3, 7):
            b0 = _body(sample_order=names, sample_labels=True, **kw)
            b1 = _body(sample_order=names, sample_labels=True, auto_height=True, **kw)
            f0, f1 = _facet_layout_fit(11, names, b0, lv), _facet_layout_fit(11, names, b1, lv)
            if not f0["names_hidden"]:
                assert not f1["names_hidden"], (names[0], kw, lv)
            if f0["labels_fit"]:
                assert f1["labels_fit"], (names[0], kw, lv)


def test_names_the_user_typed_are_not_shortened():
    names = ["Passage 0", "Passage 1", "Passage 2", "Passage 3"]
    orig = [f"LAB_20240101_P{i}" for i in range(4)]
    b = _body(gene_order=GENES[:8], sample_order=orig, labels=dict(zip(orig, names)), sample_labels=True)
    fl = _facet_layout(8, names, b, 0)
    assert all(x.replace("\n", " ") in names for x in fl["legend"]["xl"])


def test_bare_numbers_are_not_left_after_dropping_a_shared_start():
    names = ["Day 0", "Day 7", "Day 14", "Day 28"]
    fl = _facet_layout(8, names, _body(gene_order=GENES[:8], sample_order=names, sample_labels=True), 0)
    assert all(x.replace("\n", " ") in names for x in fl["legend"]["xl"])


def test_words_are_not_broken_under_wide_panels():
    names = ["Control", "Treated", "Vehicle", "Rescued"]
    fl = _facet_layout(2, names, _body(gene_order=GENES[:2], sample_order=names, sample_labels=True), 1)
    assert fl["legend"]["xl"] == names and not fl["legend"]["ang"]


def test_auto_height_that_cannot_help_does_not_grow_into_slivers():
    names = [f"S{i}_long_condition_name_here" for i in range(8)]
    b0 = _body(gene_order=GENES[:6], sample_order=names, sample_labels=True, width=1600, height=600)
    b1 = _body(gene_order=GENES[:6], sample_order=names, sample_labels=True, width=1600, height=600, auto_height=True)
    f0, f1 = _facet_layout_fit(6, names, b0, 4), _facet_layout_fit(6, names, b1, 4)
    assert f1["panel_w"] / f1["panel_h"] >= min(0.35, f0["panel_w"] / f0["panel_h"])
    assert f0["names_hidden"] or not f1["names_hidden"]


def test_one_long_name_does_not_make_auto_height_double_the_figure():
    orig = [f"LAB_2024_P{i}_treatment" for i in range(8)]
    shown = [f"P{i}" for i in range(7)] + ["Serum-free medium supplemented with 10 ng/ml TGF-beta1 for 72 h"]
    b = _body(sample_order=orig, labels=dict(zip(orig, shown)), sample_labels=True, auto_height=True)
    fl = _facet_layout_fit(11, shown, b, 1)
    assert fl["height"] < 1600 and fl["panel_w"] / fl["panel_h"] >= 0.35


def test_renaming_one_sample_keeps_the_others_trimmed():
    orig = [f"LAB_20240101_P{i}" for i in range(8)]
    shown = ["Baseline"] + orig[1:]
    b = _body(sample_order=orig, labels={orig[0]: "Baseline"}, sample_labels=True)
    fl = _facet_layout(11, shown, b, 1)
    assert [x.replace("\n", "") for x in fl["legend"]["xl"]] == ["Baseline"] + [f"P{i}" for i in range(1, 8)]


def test_vertical_names_keep_words_whole_when_a_smaller_font_allows():
    names = [f"S{i}_long_condition_name_here" for i in range(4)]
    fl = _facet_layout(2, names, _body(gene_order=GENES[:2], sample_order=names, sample_labels=True), 4)
    for x in fl["legend"]["xl"]:
        assert all(part in ("S0_long_", "S1_long_", "S2_long_", "S3_long_", "condition_", "name_", "here",
                            "S0_long_condition_", "S1_long_condition_", "S2_long_condition_", "S3_long_condition_",
                            "name_here", "condition_name_here", "long_condition_name_here")
                   or "_long_condition" in part or part.startswith("S") for part in x.split("\n")), x
        assert "conditio\n" not in x and "\nn_" not in x

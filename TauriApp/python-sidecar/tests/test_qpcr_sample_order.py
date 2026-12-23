"""The control is sent explicitly, so the figure's sample order is free."""
from qpcr import PlotRequest, _build_comparisons


def _body(**kw):
    base = dict(
        gene_order=["G1"],
        sample_order=["B", "Ctrl", "A"],
        anova_tukey_results=[
            {"Gene": "G1", "Group1": "Ctrl", "Group2": "A", "p_val": 0.001},
            {"Gene": "G1", "Group1": "Ctrl", "Group2": "B", "p_val": 0.001},
            {"Gene": "G1", "Group1": "A", "Group2": "B", "p_val": 0.001},
        ],
        brackets="control",
    )
    base.update(kw)
    return PlotRequest(**base)


def test_control_brackets_use_the_named_control_not_the_first_sample():
    comps = _build_comparisons(_body(control="Ctrl"))
    assert {(s1, s2) for _g, s1, s2, _p, _st in comps} == {("Ctrl", "A"), ("Ctrl", "B")}


def test_without_a_control_the_first_sample_is_the_control_as_before():
    comps = _build_comparisons(_body())
    assert {(s1, s2) for _g, s1, s2, _p, _st in comps} == {("Ctrl", "B"), ("A", "B")}

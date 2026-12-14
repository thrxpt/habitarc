#!/usr/bin/env python3
"""Build deterministic LaTeX appendices, code excerpts, and curated UAT evidence
for the Habitarc CPE 334 Final Project Delivery package.

Uses Python 3 standard library only so anyone with a checkout and Python 3 can
regenerate docs/deliverables/final-delivery/generated/ and verify secret hygiene.
"""

from __future__ import annotations

import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FINAL_DIR = ROOT / "docs" / "deliverables" / "final-delivery"
GENERATED_DIR = FINAL_DIR / "generated"
EVIDENCE_DIR = FINAL_DIR / "evidence"
UAT_SOURCE_DIR = Path("/Users/thrxpt/Downloads/habitarc-final-uat")
UAT_EVIDENCE_DIR = UAT_SOURCE_DIR / "evidence"

CURATED_UAT_SCREENSHOTS = [
    "EV-UAT-01a-wrong-password.png",
    "EV-UAT-01b-workspace.png",
    "EV-UAT-01c-signed-out.png",
    "EV-UAT-02a-manager-form.png",
    "EV-UAT-02d-inline-setup.png",
    "EV-UAT-02h-completed.png",
    "EV-UAT-03d-manager-reports.png",
    "EV-UAT-03g-p2-history.png",
    "EV-UAT-03h-manager-history.png",
    "EV-UAT-04a-reload-top.png",
    "EV-UAT-04c-incognito-today.png",
    "EV-UAT-05b-edit-46-rejected.png",
    "EV-UAT-05e-entry-deleted.png",
    "EV-UAT-05f-edit-35-completed.png",
    "EV-UAT-06b-target-4-rejected.png",
    "EV-UAT-06c-saved-pending.png",
    "EV-UAT-06e-today-unchanged.png",
    "EV-UAT-07c-empty-rejected.png",
    "EV-UAT-07e-due.png",
    "EV-UAT-07f-disabled-today.png",
    "EV-UAT-08a-fields-locked.png",
    "EV-UAT-08e-habit-preserved.png",
    "EV-UAT-09a-7day.png",
    "EV-UAT-09b-30day.png",
    "EV-UAT-09c-walk.png",
    "EV-UAT-10b-scheduled.png",
    "EV-UAT-10c-card.png",
]

EXCERPT_SPECS = [
    (
        ROOT / "tests" / "entries.integration.test.ts",
        1124,
        1184,
        GENERATED_DIR / "excerpt-domain.txt",
    ),
    (
        ROOT / "tests" / "access-matrix.integration.test.ts",
        363,
        444,
        GENERATED_DIR / "excerpt-access.txt",
    ),
]

FORBIDDEN_SECRET_PATTERNS = [
    re.compile(r"BETTER_AUTH_SECRET\s*=\s*[^\s#]+"),
    re.compile(r"ghp_[A-Za-z0-9]{20,}"),
    re.compile(r"AIza[0-9A-Za-z\-_]{25,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"local-accounts\.json[^.\n]*\"password\""),
]

UNICODE_REPLACEMENTS = {
    "\u00a0": " ",
    "\u00b7": r"\textperiodcentered{}",
    "\u2013": "--",
    "\u2014": "---",
    "\u2018": "`",
    "\u2019": "'",
    "\u201c": "``",
    "\u201d": "''",
    "\u2190": r"$\leftarrow$",
    "\u2192": r"$\rightarrow$",
    "\u2212": r"$-$",
    "\u2264": r"$\le$",
    "\u2265": r"$\ge$",
    "\u2713": "PASS",
    "\u2714": "PASS",
    "\u2717": "FAIL",
}

CODE_UNICODE_REPLACEMENTS = {
    "\u00a0": " ",
    "\u00b7": ".",
    "\u2013": "-",
    "\u2014": "--",
    "\u2018": "'",
    "\u2019": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2190": "<-",
    "\u2192": "->",
    "\u2212": "-",
    "\u2264": "<=",
    "\u2265": ">=",
}

LATEX_SPECIALS = {
    "\\": r"\textbackslash{}",
    "{": r"\{",
    "}": r"\}",
    "$": r"\$",
    "&": r"\&",
    "%": r"\%",
    "#": r"\#",
    "_": r"\_",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}

INLINE_TOKEN_RE = re.compile(
    r"(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|(?<![\w])_[^_\n]+_(?![\w])|https?://[^\s)>]+)"
)


def normalize_unicode(text: str, for_code: bool = False) -> str:
    """Replace supported Unicode punctuation/math symbols with safe TeX or ASCII."""
    table = CODE_UNICODE_REPLACEMENTS if for_code else UNICODE_REPLACEMENTS
    out: list[str] = []
    for ch in text:
        if ch in table:
            out.append(table[ch])
        elif ord(ch) > 127:
            raise ValueError(f"Unsupported non-ASCII character U+{ord(ch):04X} ({ch!r}) in: {text[:80]!r}")
        else:
            out.append(ch)
    return "".join(out)


LONG_PROSE_HYPHENATIONS = {
    "Chotchuangsakulchai": r"Chot\-chuang\-sakul\-chai",
    "Requirement": r"Require\-ment",
}


def escape_tex(text: str, allow_breaks: bool = False) -> str:
    """Escape plain prose for LaTeX after normalizing Unicode."""
    parts: list[str] = []
    for idx, ch in enumerate(text):
        if ch in LATEX_SPECIALS:
            parts.append(LATEX_SPECIALS[ch])
        elif ch in UNICODE_REPLACEMENTS:
            parts.append(UNICODE_REPLACEMENTS[ch])
        elif ord(ch) > 127:
            raise ValueError(f"Unsupported non-ASCII character U+{ord(ch):04X} ({ch!r}) in: {text[:80]!r}")
        else:
            parts.append(ch)
        if allow_breaks and ch in {"/", "_", "."}:
            # Avoid breaking a trailing period followed by whitespace/end.
            nxt = text[idx + 1] if idx + 1 < len(text) else " "
            if ch != "." or nxt.isalnum():
                parts.append(r"\allowbreak{}")
    joined = "".join(parts)
    if allow_breaks:
        for word, hyphenated in LONG_PROSE_HYPHENATIONS.items():
            joined = joined.replace(word, hyphenated)
    return joined


def format_inline_code(raw: str) -> str:
    """Escape inline code and allow clean line wraps at delimiters and long hashes."""
    normalized = normalize_unicode(raw, for_code=True)
    out: list[str] = []
    alnum_run = 0
    for idx, ch in enumerate(normalized):
        if ch.isupper() and idx > 0 and normalized[idx - 1].islower() and len(normalized) > 12:
            out.append(r"\allowbreak{}")
            alnum_run = 0
        escaped = LATEX_SPECIALS.get(ch, ch)
        out.append(escaped)
        if ch in {"/", "_", "-", ".", ":"}:
            out.append(r"\allowbreak{}")
            alnum_run = 0
        elif ch.isalnum():
            alnum_run += 1
            if alnum_run >= 12:
                out.append(r"\allowbreak{}")
                alnum_run = 0
        else:
            alnum_run = 0
    return r"\code{" + "".join(out) + "}"


def render_inline(text: str, in_table: bool = False) -> str:
    """Convert inline Markdown spans (code, links, URLs, bold, italic) to LaTeX."""
    tokens = INLINE_TOKEN_RE.split(text)
    out: list[str] = []
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith("`") and tok.endswith("`") and len(tok) >= 2:
            out.append(format_inline_code(tok[1:-1]))
        elif tok.startswith("[") and "](" in tok and tok.endswith(")"):
            idx = tok.rfind("](")
            label = tok[1:idx]
            url = tok[idx + 2 : -1]
            rendered_label = render_inline(label, in_table=in_table)
            if url.startswith("https://") or url.startswith("http://"):
                safe_url = url.replace("%", r"\%").replace("#", r"\#")
                out.append(rf"\href{{{safe_url}}}{{{rendered_label}}}")
            else:
                out.append(rendered_label)
        elif tok.startswith("https://") or tok.startswith("http://"):
            safe_url = tok.replace("%", r"\%").replace("#", r"\#")
            out.append(rf"\url{{{safe_url}}}")
        elif tok.startswith("**") and tok.endswith("**") and len(tok) >= 4:
            out.append(r"\textbf{" + render_inline(tok[2:-2], in_table=in_table) + "}")
        elif (
            (tok.startswith("*") and tok.endswith("*") and len(tok) >= 3)
            or (tok.startswith("_") and tok.endswith("_") and len(tok) >= 3)
        ):
            out.append(r"\emph{" + render_inline(tok[1:-1], in_table=in_table) + "}")
        else:
            out.append(escape_tex(tok, allow_breaks=in_table))
    return "".join(out)


def render_heading_title(raw_title: str) -> str:
    """Render a Markdown heading title with a clean hyperref PDF-bookmark fallback."""
    rendered = render_inline(raw_title)
    if "\\" not in rendered:
        return rendered
    plain = re.sub(r"`([^`]+)`", r"\1", raw_title)
    plain = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", plain)
    plain = plain.replace("**", "")
    plain = normalize_unicode(plain, for_code=True)
    plain_escaped = escape_tex(plain)
    return rf"\texorpdfstring{{{rendered}}}{{{plain_escaped}}}"


def split_md_row(line: str) -> list[str]:
    """Split a pipe-delimited Markdown table row while respecting escaped pipes."""
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    cells: list[str] = []
    buf: list[str] = []
    escape = False
    for ch in stripped:
        if escape:
            buf.append(ch)
            escape = False
        elif ch == "\\":
            escape = True
        elif ch == "|":
            cells.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    cells.append("".join(buf).strip())
    return cells


def is_separator_row(line: str) -> bool:
    """Return True if a line is a Markdown table separator row like | --- | --: |."""
    s = line.strip()
    if "|" not in s:
        return False
    cells = split_md_row(s)
    return bool(cells) and all(re.fullmatch(r":?-{2,}:?", c.replace(" ", "")) for c in cells)


def choose_column_widths(headers: list[str], total_mm: float) -> list[float]:
    """Choose proportional column widths (in mm) tailored to known table schemas."""
    n = len(headers)
    joined = " | ".join(h.lower() for h in headers)
    if n == 2:
        if "record" in joined:
            weights = [0.24, 0.76]
        elif "surface" in joined:
            weights = [0.22, 0.78]
        elif "item" in joined or "group" in joined:
            weights = [0.27, 0.73]
        else:
            weights = [0.13, 0.87]
    elif n == 3:
        if "action" in joined and "expected" in joined:
            weights = [0.05, 0.43, 0.52]
        elif "target and measurement" in joined:
            weights = [0.18, 0.64, 0.18]
        else:
            weights = [0.22, 0.34, 0.44]
    elif n == 4:
        if "setup and action" in joined:
            weights = [0.17, 0.13, 0.34, 0.36]
        elif "anonymous" in joined:
            weights = [0.28, 0.14, 0.29, 0.29]
        elif "command" in joined and "details" in joined:
            weights = [0.17, 0.33, 0.10, 0.40]
        else:
            weights = [0.19, 0.25, 0.28, 0.28]
    elif n == 6:
        weights = [0.11, 0.10, 0.15, 0.24, 0.24, 0.16]
    elif n == 7:
        if "implementation tickets" in joined:
            weights = [0.05, 0.18, 0.15, 0.14, 0.06, 0.12, 0.30]
        else:
            weights = [0.10, 0.10, 0.16, 0.12, 0.13, 0.28, 0.11]
    elif n == 8:
        weights = [0.105, 0.125, 0.250, 0.115, 0.085, 0.135, 0.110, 0.075]
    else:
        weights = [1.0 / n] * n
    s = sum(weights)
    return [round(total_mm * w / s, 1) for w in weights]


def render_table(rows: list[list[str]]) -> str:
    """Render a Markdown table as a page-breakable LaTeX longtable."""
    if not rows:
        return ""
    ncols = len(rows[0])
    # A4 width 210mm - 32mm margins = 178mm textwidth; tabcolsep=3pt (~2.4mm padding per col).
    usable_mm = 178.0 - (2.4 * ncols)
    widths = choose_column_widths(rows[0], usable_mm)
    colspec = " ".join(rf">{{\RaggedRight\arraybackslash}}p{{{w:.1f}mm}}" for w in widths)
    if ncols >= 8:
        size_cmd = r"\fontsize{6.2}{7.5}\selectfont"
    elif ncols == 7:
        size_cmd = r"\scriptsize"
    else:
        size_cmd = r"\footnotesize"

    lines = [
        "{",
        r"\setlength{\tabcolsep}{3pt}",
        size_cmd,
        rf"\begin{{longtable}}{{{colspec}}}",
        r"\toprule",
        " & ".join(r"\textbf{" + render_inline(c, in_table=True) + "}" for c in rows[0]) + r" \\",
        r"\midrule",
        r"\endfirsthead",
        r"\toprule",
        " & ".join(r"\textbf{" + render_inline(c, in_table=True) + "}" for c in rows[0]) + r" \\",
        r"\midrule",
        r"\endhead",
        r"\midrule",
        rf"\multicolumn{{{ncols}}}{{r}}{{\emph{{Continued on next page}}}} \\",
        r"\endfoot",
        r"\bottomrule",
        r"\endlastfoot",
    ]
    for row in rows[1:]:
        padded = row + [""] * (ncols - len(row))
        lines.append(" & ".join(render_inline(c, in_table=True) if c else "--" for c in padded[:ncols]) + r" \\")
        lines.append(r"\addlinespace[2pt]")
    lines.extend([r"\end{longtable}", "}", ""])
    return "\n".join(lines)


def convert_markdown(md_text: str, heading_shift: int = 1) -> str:
    """Convert structured Habitarc Markdown into clean LaTeX."""
    raw_lines = md_text.splitlines()
    out: list[str] = []
    i = 0
    list_stack: list[tuple[str, int]] = []  # (env_name, indent)

    def close_lists(target_indent: int = -1) -> None:
        while list_stack and list_stack[-1][1] >= target_indent:
            env, _ = list_stack.pop()
            out.append(rf"\end{{{env}}}")

    heading_cmds = [r"\section", r"\subsection", r"\subsubsection", r"\paragraph*"]

    while i < len(raw_lines):
        line = raw_lines[i]
        stripped = line.strip()

        if not stripped:
            close_lists(-1)
            i += 1
            continue

        if stripped == "---":
            close_lists(-1)
            out.append(r"\vspace{4pt}\hrule\vspace{6pt}")
            i += 1
            continue

        heading_match = re.match(r"^(#{1,4})\s+(.*)$", stripped)
        if heading_match:
            close_lists(-1)
            level = min(len(heading_match.group(1)) - 1 + heading_shift, len(heading_cmds) - 1)
            cmd = heading_cmds[level]
            title = render_heading_title(heading_match.group(2).strip())
            out.append(f"{cmd}{{{title}}}")
            i += 1
            continue

        if stripped.startswith("```"):
            close_lists(-1)
            i += 1
            code_lines: list[str] = []
            while i < len(raw_lines) and not raw_lines[i].strip().startswith("```"):
                code_lines.append(normalize_unicode(raw_lines[i], for_code=True))
                i += 1
            i += 1  # consume closing fence
            out.append(r"\begin{lstlisting}[basicstyle=\ttfamily\scriptsize,breaklines=true]")
            out.extend(code_lines)
            out.append(r"\end{lstlisting}")
            continue

        if stripped.startswith("|") and i + 1 < len(raw_lines) and is_separator_row(raw_lines[i + 1]):
            close_lists(-1)
            rows = [split_md_row(raw_lines[i])]
            i += 2
            while i < len(raw_lines) and raw_lines[i].strip().startswith("|"):
                rows.append(split_md_row(raw_lines[i]))
                i += 1
            out.append(render_table(rows))
            continue

        checkbox_match = re.match(r"^(\s*)-\s+\[([ xX])\]\s+(.*)$", line)
        if checkbox_match:
            indent = len(checkbox_match.group(1))
            mark = r"\textbf{[x]}" if checkbox_match.group(2).lower() == "x" else r"[ ]"
            close_lists(indent + 1)
            if not list_stack or list_stack[-1][1] < indent:
                list_stack.append(("itemize", indent))
                out.append(r"\begin{itemize}[leftmargin=1.5em,itemsep=2pt]")
            out.append(rf"\item {mark} {render_inline(checkbox_match.group(3).strip())}")
            i += 1
            continue

        bullet_match = re.match(r"^(\s*)-\s+(.*)$", line)
        if bullet_match:
            indent = len(bullet_match.group(1))
            close_lists(indent + 1)
            if not list_stack or list_stack[-1][1] < indent or list_stack[-1][0] != "itemize":
                if list_stack and list_stack[-1][1] == indent:
                    close_lists(indent)
                list_stack.append(("itemize", indent))
                out.append(r"\begin{itemize}[leftmargin=1.5em,itemsep=2pt]")
            out.append(rf"\item {render_inline(bullet_match.group(2).strip())}")
            i += 1
            continue

        ordered_match = re.match(r"^(\s*)\d+\.\s+(.*)$", line)
        if ordered_match:
            indent = len(ordered_match.group(1))
            close_lists(indent + 1)
            if not list_stack or list_stack[-1][1] < indent or list_stack[-1][0] != "enumerate":
                if list_stack and list_stack[-1][1] == indent:
                    close_lists(indent)
                list_stack.append(("enumerate", indent))
                out.append(r"\begin{enumerate}[leftmargin=1.8em,itemsep=2pt]")
            out.append(rf"\item {render_inline(ordered_match.group(2).strip())}")
            i += 1
            continue

        # Regular paragraph: join contiguous plain lines.
        close_lists(-1)
        para_lines = [stripped]
        i += 1
        while i < len(raw_lines):
            nxt = raw_lines[i]
            nxt_s = nxt.strip()
            if (
                not nxt_s
                or nxt_s == "---"
                or re.match(r"^#{1,4}\s+", nxt_s)
                or nxt_s.startswith("```")
                or nxt_s.startswith("|")
                or re.match(r"^\s*-\s+", nxt)
                or re.match(r"^\s*\d+\.\s+", nxt)
            ):
                break
            para_lines.append(nxt_s)
            i += 1
        out.append(render_inline(" ".join(para_lines)))
        out.append("")

    close_lists(-1)
    return "\n".join(out) + "\n"


def copy_curated_screenshots() -> None:
    """Copy verified BunnyFit UAT PNG screenshots into docs/deliverables/final-delivery/evidence/."""
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    for filename in CURATED_UAT_SCREENSHOTS:
        src = UAT_EVIDENCE_DIR / filename
        if not src.is_file() or src.stat().st_size == 0:
            raise FileNotFoundError(f"Missing or empty UAT screenshot: {src}")
        shutil.copy2(src, EVIDENCE_DIR / filename)


def write_excerpts() -> None:
    """Extract verbatim domain and access automated test excerpts as .txt files."""
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    for src, start_line, end_line, dest in EXCERPT_SPECS:
        lines = src.read_text(encoding="utf-8").splitlines()
        if len(lines) < end_line:
            raise ValueError(f"{src} has {len(lines)} lines, expected at least {end_line}")
        snippet = "\n".join(normalize_unicode(line, for_code=True) for line in lines[start_line - 1 : end_line])
        dest.write_text(snippet + "\n", encoding="utf-8")


def write_appendices() -> None:
    """Generate LaTeX Appendix A..E files from authoritative repository and UAT Markdown."""
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)

    # Appendix A: SRS + Glossary + v1.0.0 alignment note
    srs_note = (
        r"\begin{calloutbox}{Final Release Alignment Note (\texttt{v1.0.0} / \texttt{dbc97d7})}"
        "\n"
        r"The baseline requirements below preserve all 12 Functional Requirements (\texttt{FR-01}--\texttt{FR-12}), "
        r"17 Business Rules (\texttt{BR-01}--\texttt{BR-17}), and 8 Non-Functional Requirements "
        r"(\texttt{NFR-01}--\texttt{NFR-08}) without silent deletion. Subsequent approved changes are recorded "
        r"alongside the preserved baseline: (1) Lab 5 moved GCP hosting on 22 November 2026 to the Student Cloud "
        r"Portal (\code{sd31d6c61} / \code{sd31d6c61-pg}, ADR 0002); (2) Lab 6 defect/enhancement \code{\#44} "
        r"(PRs \code{\#46}/\code{\#49}) added explicit \code{* Required} and \code{(optional)} form markers; and "
        r"(3) Lab 7 maintenance \code{M01} / \code{\#45} (PR \code{\#51}) moved \textbf{Start your Habit} inline "
        r"directly beneath the selected Activity Template card. All baseline features \code{F01}--\code{F11} are "
        r"released in \code{v1.0.0}; the sole remaining IAM-blocked \code{NFR-06} verification gate under \code{F12} is disclosed in Parts C and D."
        "\n"
        r"\end{calloutbox}"
        "\n\n"
    )
    app_a = (
        r"\section{Appendix A: Final Software Requirements Specification and Glossary}\label{app:srs}"
        + "\n"
        + srs_note
        + convert_markdown((ROOT / "docs" / "srs.md").read_text(encoding="utf-8"), heading_shift=1)
        + "\n"
        + convert_markdown((ROOT / "GLOSSARY.md").read_text(encoding="utf-8"), heading_shift=1)
        + r"\label{app:srs-end}"
        + "\n"
    )
    (GENERATED_DIR / "appendix-a-srs.tex").write_text(app_a, encoding="utf-8")

    # Appendix B: Feature inventory + M01 summary
    m01_section = (
        r"\subsection{Approved Maintenance Extension (M01 / Issue \#20 / \#45)}"
        "\n"
        r"Maintenance ticket \code{M01} (\href{https://github.com/thrxpt/habitarc/issues/20}{\#20}) implemented "
        r"enhancement \href{https://github.com/thrxpt/habitarc/issues/45}{\#45} via reviewed "
        r"\href{https://github.com/thrxpt/habitarc/pull/51}{PR \#51} (\code{50372b1}, merged 29 November 2026, "
        r"deployed on \code{sd31d6c61-00010-jik}, promoted into \code{v1.0.0}). Clicking an Activity Template "
        r"opens \textbf{Start your Habit} inline directly below that template card with accessible disclosure state "
        r"(\code{aria-expanded}, \code{aria-controls}) and keyboard tab order. BunnyFit independently passed "
        r"retest \code{EV-RT45-1}--\code{6} on \code{50372b1} and item 2 on \code{v1.0.0} (\code{EV-UAT-02d})."
        "\n"
    )
    app_b = (
        r"\section{Appendix B: Final Feature Inventory}\label{app:features}"
        + "\n"
        + convert_markdown((ROOT / "docs" / "features.md").read_text(encoding="utf-8"), heading_shift=1)
        + "\n"
        + m01_section
        + r"\label{app:features-end}"
        + "\n"
    )
    (GENERATED_DIR / "appendix-b-features.tex").write_text(app_b, encoding="utf-8")

    # Appendix C: System-Level SDS + ADRs + v1.0.0 alignment note
    sds_note = (
        r"\begin{calloutbox}{v1.0.0 Released Architecture Alignment}"
        "\n"
        r"The System-Level SDS preserves its Sprint 1 status banner verbatim; the final \code{v1.0.0} release "
        r"(\code{dbc97d7}) realizes every planned Sprint 1--3 responsibility within the same modular TanStack Start "
        r"monolith: (1) all seven Drizzle PostgreSQL migrations (\code{0000\_auth.sql} through "
        r"\code{0006\_habit-reminder-time.sql}); (2) all 18 exported typed server functions in "
        r"\code{src/server/functions.ts} (\code{getIdentity}, \code{getWorkspace}, \code{listTemplates}, "
        r"\code{createTemplate}, \code{updateTemplate}, \code{archiveTemplate}, \code{listHabits}, "
        r"\code{createHabit}, \code{reviseGoal}, \code{archiveHabit}, \code{setReminder}, \code{getToday}, "
        r"\code{getTrackingWorkspace}, \code{getHistory}, \code{getReport}, \code{createEntry}, "
        r"\code{updateEntry}, \code{deleteEntry}); and (3) Student Cloud Portal hosting (\code{sd31d6c61} "
        r"Cloud Run, \code{sd31d6c61-pg} Cloud SQL \code{POSTGRES\_16\_15}, Secret Manager slots "
        r"\code{sd31d6c61-app-secret-1}/\code{2}, and GitHub OIDC) per ADR 0002."
        "\n"
        r"\end{calloutbox}"
        "\n\n"
    )
    adr_texts = "\n".join(
        convert_markdown(p.read_text(encoding="utf-8"), heading_shift=1)
        for p in sorted((ROOT / "docs" / "adr").glob("*.md"))
    )
    app_c = (
        r"\section{Appendix C: System-Level Design Specification (SDS) and ADRs}\label{app:sds}"
        + "\n"
        + sds_note
        + convert_markdown((ROOT / "docs" / "system-sds.md").read_text(encoding="utf-8"), heading_shift=1)
        + "\n"
        + r"\subsection{Architecture Decision Records (ADRs 0001--0004)}"
        + "\n"
        + adr_texts
        + r"\label{app:sds-end}"
        + "\n"
    )
    (GENERATED_DIR / "appendix-c-sds.tex").write_text(app_c, encoding="utf-8")

    # Appendix D: All 12 feature contracts + M01 delta
    contract_files = (
        sorted((ROOT / "docs" / "sprints" / "sprint-1").glob("*.md"))
        + sorted((ROOT / "docs" / "sprints" / "sprint-2").glob("*.md"))
        + sorted((ROOT / "docs" / "sprints" / "sprint-3").glob("*.md"))
    )
    contracts_tex = "\n".join(
        convert_markdown(p.read_text(encoding="utf-8"), heading_shift=1) for p in contract_files
    )
    m01_contract = (
        r"\subsection{M01 --- Inline Habit Setup Maintenance Delta (\#45 / PR \#51)}"
        "\n"
        r"Adds requirement \code{AC-M01-1 / STS-M01-1}: selecting an Activity Template expands "
        r"\textbf{Start your Habit} inline directly below that template card, manages \code{aria-expanded} and "
        r"\code{aria-controls}, maintains sequential keyboard navigation, switches cleanly across templates, and "
        r"collapses on re-activation. Verified in \code{tests/workspace-habits.test.tsx}, \code{e2e/habit-setup.spec.ts}, "
        r"and BunnyFit independent retest on \code{50372b1} and \code{v1.0.0} (\code{EV-UAT-02d})."
        "\n"
    )
    app_d = (
        r"\section{Appendix D: Complete Feature Contracts, AC, and STS (F01--F12 and M01)}\label{app:contracts}"
        + "\n"
        + contracts_tex
        + "\n"
        + m01_contract
        + r"\label{app:contracts-end}"
        + "\n"
    )
    (GENERATED_DIR / "appendix-d-contracts.tex").write_text(app_d, encoding="utf-8")

    # Appendix E: Independent BunnyFit final UAT record
    uat_md = (UAT_SOURCE_DIR / "uat-quick-test.md").read_text(encoding="utf-8")
    app_e = (
        r"\section{Appendix E: Independent Final UAT Execution Record (BunnyFit, v1.0.0)}\label{app:uat}"
        + "\n"
        + convert_markdown(uat_md, heading_shift=1)
        + r"\label{app:uat-end}"
        + "\n"
    )
    (GENERATED_DIR / "appendix-e-uat.tex").write_text(app_e, encoding="utf-8")


def verify_no_secrets() -> None:
    """Scan all files in docs/deliverables/final-delivery/ for accidental secrets."""
    scanned = 0
    for path in sorted(FINAL_DIR.rglob("*")):
        if path.is_file() and path.suffix in {".tex", ".txt", ".md"}:
            scanned += 1
            content = path.read_text(encoding="utf-8")
            for pattern in FORBIDDEN_SECRET_PATTERNS:
                if pattern.search(content):
                    raise RuntimeError(f"Secret hygiene check failed on {path}: matched {pattern.pattern}")
    print(f"Secret hygiene check passed across {scanned} text files.")


def main() -> None:
    """Run screenshot sync, excerpt extraction, appendix generation, and secret audit."""
    copy_curated_screenshots()
    write_excerpts()
    write_appendices()
    verify_no_secrets()
    print(
        f"Generated {len(CURATED_UAT_SCREENSHOTS)} screenshots, "
        f"{len(EXCERPT_SPECS)} code excerpts, and 5 LaTeX appendices in {FINAL_DIR}."
    )


if __name__ == "__main__":
    main()

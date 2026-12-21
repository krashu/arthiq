"""OpenAPI <-> TypeScript schema-drift check (ADR-0005 / frontend/lib/api/client.ts).

Frontend API types in ``frontend/lib/api/client.ts`` (plus sibling API client modules) are
hand-mirrored from backend Pydantic models. ``tsc --noEmit`` cannot catch added backend fields
or expanded enum literals that the UI merely forwards, so this test compares FastAPI's live
``app.openapi()`` schemas against the parsed TypeScript types for bidirectional field presence
and union-member parity.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from app.main import app
from app.schemas import CategoryTreeRead

REPO_ROOT = Path(__file__).resolve().parents[2]
TS_CLIENT_FILES = (
    REPO_ROOT / "frontend/lib/api/client.ts",
    REPO_ROOT / "frontend/lib/api/portfolio-timeseries.ts",
    REPO_ROOT / "frontend/src/api/rebalancing.ts",
    REPO_ROOT / "frontend/lib/types/investment-accounts.ts",
)

# Intentional TS type names that differ from the backend Pydantic schema name.
_TS_TO_OPENAPI_NAME: dict[str, str] = {
    "AuthUser": "UserRead",
    "StatementIssuer": "StatementIssuerRead",
    "CategoryPalette": "CategoryPaletteRead",
    "TransferCreate": "TransactionTransferCreate",
    "PortfolioSummaryResponse": "PortfolioSummary",
    "Benchmark": "BenchmarkRead",
    "PortfolioPerformanceResponse": "PortfolioPerformance",
    "PriceRun": "PriceSyncRunRead",
    "PeerContact": "PeerContactRead",
    "PeerContactWithBalance": "PeerContactWithBalanceRead",
    "PeerEntry": "PeerEntryRead",
    "PeerLedgerSummary": "PeerLedgerSummaryRead",
    "PeerContactCreatePayload": "PeerContactCreate",
    "PeerContactUpdatePayload": "PeerContactUpdate",
    "PeerEntryCreatePayload": "PeerEntryCreate",
    "PeerSettlePayload": "PeerSettleRequest",
}

# Pure client query-parameter bags that do not mirror a Pydantic schema object.
_CLIENT_ONLY_TYPES = frozenset(
    {
        "FetchPortfolioTimeseriesParams",
        "ListHoldingsParams",
        "ListInvestmentTransactionsParams",
        "ListTransactionsParams",
    }
)

# Query-parameter and response enum pairs that are not tied to a single object schema field
# or are aliased as standalone exported unions.
_QUERY_ENUM_TARGETS: tuple[tuple[str, str, str], ...] = (
    ("TimelineRange", "/api/v1/net-worth/timeline", "range"),
    ("YearType", "/api/v1/dashboards/cashflow-waterfall", "year_type"),
    ("ScopeType", "/api/v1/portfolio/timeseries", "scope"),
    ("AllocationScopeType", "/api/v1/rebalancing/targets", "scope"),
    ("CategoryKind", "/api/v1/categories", "kind"),
    ("InvestmentTransactionType", "/api/v1/investment-transactions", "transaction_type"),
    ("TransactionType", "/api/v1/transactions", "transaction_type"),
)


def _strip_comments(source: str) -> str:
    """Strip ``//`` and ``/* ... */`` comments inside TypeScript type blocks."""
    out: list[str] = []
    i = 0
    n = len(source)
    in_str: str | None = None
    while i < n:
        c = source[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(source[i + 1])
                i += 2
                continue
            if c == in_str:
                in_str = None
            i += 1
        elif c in ('"', "'", "`"):
            in_str = c
            out.append(c)
            i += 1
        elif source[i : i + 2] == "//":
            while i < n and source[i] != "\n":
                i += 1
        elif source[i : i + 2] == "/*":
            i += 2
            while i < n and source[i : i + 2] != "*/":
                i += 1
            i += 2
        else:
            out.append(c)
            i += 1
    return "".join(out)


def _extract_brace_block(source: str, open_idx: int) -> tuple[str, int]:
    """Return ``(inner_text, next_index)`` for a ``{ ... }`` block, skipping comments/strings."""
    assert source[open_idx] == "{"
    depth = 0
    i = open_idx
    n = len(source)
    in_str: str | None = None
    while i < n:
        c = source[i]
        if in_str:
            if c == "\\" and i + 1 < n:
                i += 2
                continue
            if c == in_str:
                in_str = None
        else:
            if source[i : i + 2] == "//":
                while i < n and source[i] != "\n":
                    i += 1
                continue
            if source[i : i + 2] == "/*":
                i += 2
                while i < n and source[i : i + 2] != "*/":
                    i += 1
                i += 2
                continue
            if c in ('"', "'", "`"):
                in_str = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    return source[open_idx + 1 : i], i + 1
        i += 1
    raise ValueError("Unclosed brace block in TypeScript type definition")


def _split_top_level_fields(body: str) -> dict[str, str]:
    """Extract ``{ field: type }`` pairs at top level of a TypeScript object type body."""
    depth_brace = 0
    depth_paren = 0
    depth_bracket = 0
    depth_angle = 0
    in_str: str | None = None
    chunks: list[str] = []
    start = 0
    n = len(body)
    i = 0
    while i < n:
        c = body[i]
        if in_str:
            if c == "\\" and i + 1 < n:
                i += 2
                continue
            if c == in_str:
                in_str = None
        else:
            if c in ('"', "'", "`"):
                in_str = c
            elif c == "{":
                depth_brace += 1
            elif c == "}":
                depth_brace -= 1
            elif c == "(":
                depth_paren += 1
            elif c == ")":
                depth_paren -= 1
            elif c == "[":
                depth_bracket += 1
            elif c == "]":
                depth_bracket -= 1
            elif c == "<":
                depth_angle += 1
            elif c == ">" and (i == 0 or body[i - 1] != "="):
                depth_angle = max(0, depth_angle - 1)
            elif (
                c in (";", "\n")
                and depth_brace == 0
                and depth_paren == 0
                and depth_bracket == 0
                and depth_angle == 0
            ):
                chunks.append(body[start:i])
                start = i + 1
        i += 1
    chunks.append(body[start:])

    joined: list[str] = []
    for raw in chunks:
        s = raw.strip()
        if not s:
            continue
        if joined and (
            s.startswith(("|", "&", "}")) or joined[-1].rstrip().endswith((":", "|", "&", "="))
        ):
            joined[-1] = joined[-1].rstrip() + " " + s
        else:
            joined.append(s)

    fields: dict[str, str] = {}
    for chunk in joined:
        match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\??\s*:\s*(.+)$", chunk, re.S)
        if match:
            fields[match.group(1)] = match.group(2).strip()
    return fields


def _parse_ts_file(
    text: str,
) -> tuple[dict[str, dict[str, str]], dict[str, str], dict[str, str]]:
    """Return ``(objects, type_aliases, string_constants)`` from a TypeScript API file."""
    objects: dict[str, dict[str, str]] = {}
    intersections: dict[str, tuple[str, dict[str, str]]] = {}
    aliases: dict[str, str] = {}
    constants: dict[str, str] = {}

    for const_match in re.finditer(
        r'^export\s+const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]+)"(?:\s+as\s+const)?\s*;',
        text,
        re.M,
    ):
        constants[const_match.group(1)] = const_match.group(2)

    pos = 0
    pattern = re.compile(r"^export\s+(type|interface)\s+([A-Za-z_][A-Za-z0-9_]*)\s*", re.M)
    while match := pattern.search(text, pos):
        kind, name = match.group(1), match.group(2)
        idx = match.end()
        if kind == "interface":
            if idx < len(text) and text[idx] == "{":
                body, end = _extract_brace_block(text, idx)
                objects[name] = _split_top_level_fields(_strip_comments(body))
                pos = end
                continue
        elif idx < len(text) and text[idx] == "=":
            idx += 1
            while idx < len(text) and text[idx].isspace():
                idx += 1
            if idx < len(text) and text[idx] == "{":
                body, end = _extract_brace_block(text, idx)
                objects[name] = _split_top_level_fields(_strip_comments(body))
                pos = end
                continue
            inter = re.match(r"([A-Za-z_][A-Za-z0-9_]*)\s*&\s*\{", text[idx:])
            if inter:
                base = inter.group(1)
                brace_pos = idx + inter.end() - 1
                body, end = _extract_brace_block(text, brace_pos)
                intersections[name] = (base, _split_top_level_fields(_strip_comments(body)))
                pos = end
                continue
            semi = text.find(";", idx)
            if semi != -1:
                aliases[name] = _strip_comments(text[idx:semi]).strip()
                pos = semi + 1
                continue
        pos = idx + 1

    for name, (base, extra) in intersections.items():
        merged = dict(objects.get(base, {}))
        merged.update(extra)
        objects[name] = merged

    return objects, aliases, constants


def _resolve_ts_union(
    expr: str,
    objects: dict[str, dict[str, str]],
    unions: dict[str, list[str]],
    constants: dict[str, str],
) -> list[str] | None:
    """Resolve a TS type expression into closed string literal members, if it is one."""
    cleaned = expr.strip()
    while cleaned.endswith("[]"):
        cleaned = cleaned[:-2].strip()
    if cleaned.startswith("Array<") and cleaned.endswith(">"):
        cleaned = cleaned[len("Array<") : -1].strip()

    parts = [p.strip() for p in cleaned.split("|") if p.strip()]
    non_null = [p for p in parts if p not in ("null", "undefined")]
    if not non_null:
        return None
    if len(non_null) == 1:
        single = non_null[0]
        if single.endswith("[]"):
            return _resolve_ts_union(single[:-2], objects, unions, constants)
        if single in unions:
            return unions[single]
        idx_match = re.fullmatch(r'([A-Za-z_][A-Za-z0-9_]*)\["([A-Za-z_][A-Za-z0-9_]*)"\]', single)
        if idx_match:
            target = objects.get(idx_match.group(1), {}).get(idx_match.group(2))
            if target is not None:
                return _resolve_ts_union(target, objects, unions, constants)
        typeof_match = re.fullmatch(r"typeof\s+([A-Za-z_][A-Za-z0-9_]*)", single)
        if typeof_match and typeof_match.group(1) in constants:
            return [constants[typeof_match.group(1)]]

    literals: list[str] = []
    for part in non_null:
        if re.fullmatch(r'"[^"]+"|\'[^\']+\'', part):
            literals.append(part[1:-1])
        else:
            return None
    return literals


def _openapi_enum_values(schema: dict[str, Any], components: dict[str, Any]) -> list[str] | None:
    """Extract string enum members from an OpenAPI schema (handling $ref, nullable, arrays)."""
    if "$ref" in schema:
        ref = schema["$ref"].rsplit("/", 1)[-1]
        return _openapi_enum_values(components[ref], components)
    if "enum" in schema:
        return [str(v) for v in schema["enum"]]
    if "const" in schema:
        return [str(schema["const"])]
    if schema.get("type") == "array" and isinstance(schema.get("items"), dict):
        return _openapi_enum_values(schema["items"], components)
    for key in ("anyOf", "oneOf"):
        if key in schema:
            vals: list[str] = []
            for sub in schema[key]:
                if sub == {"type": "null"}:
                    continue
                sub_vals = _openapi_enum_values(sub, components)
                if sub_vals is None:
                    return None
                vals.extend(sub_vals)
            return vals if vals else None
    return None


def _load_ts_contracts() -> tuple[dict[str, dict[str, str]], dict[str, list[str]], dict[str, str]]:
    objects: dict[str, dict[str, str]] = {}
    aliases: dict[str, str] = {}
    constants: dict[str, str] = {}
    for path in TS_CLIENT_FILES:
        if not path.is_file():
            pytest.skip(f"frontend file not present in workspace: {path}")
        file_objs, file_aliases, file_consts = _parse_ts_file(path.read_text(encoding="utf-8"))
        objects.update(file_objs)
        aliases.update(file_aliases)
        constants.update(file_consts)

    unions: dict[str, list[str]] = {}
    for name, rhs in aliases.items():
        if members := _resolve_ts_union(rhs, objects, unions, constants):
            unions[name] = members
    return objects, unions, constants


def test_openapi_and_typescript_schemas_have_no_field_or_union_drift() -> None:
    objects, unions, constants = _load_ts_contracts()
    spec = app.openapi()
    components: dict[str, Any] = spec["components"]["schemas"]

    # CategoryTreeRead is returned behind response_model=None on GET /categories?tree=true.
    schema_overrides = {"CategoryTreeRead": CategoryTreeRead.model_json_schema()}

    unmapped_ts_types: set[str] = set()
    field_drifts: list[str] = []
    union_drifts: list[str] = []

    for ts_name, ts_fields in sorted(objects.items()):
        oa_name = _TS_TO_OPENAPI_NAME.get(ts_name, ts_name)
        schema = schema_overrides.get(ts_name) or components.get(oa_name)
        if schema is None:
            unmapped_ts_types.add(ts_name)
            continue

        oa_props: dict[str, Any] = schema.get("properties", {})
        missing_in_ts = sorted(set(oa_props) - set(ts_fields))
        extra_in_ts = sorted(set(ts_fields) - set(oa_props))
        if missing_in_ts or extra_in_ts:
            field_drifts.append(
                f"{ts_name} <-> {oa_name}: missing_in_ts={missing_in_ts}, extra_in_ts={extra_in_ts}"
            )

        for field_name, field_type in ts_fields.items():
            if field_name not in oa_props:
                continue
            oa_enum = _openapi_enum_values(oa_props[field_name], components)
            if oa_enum is None:
                continue
            ts_enum = _resolve_ts_union(field_type, objects, unions, constants)
            if ts_enum is None:
                union_drifts.append(
                    f"{ts_name}.{field_name}: expected closed union {oa_enum}, got {field_type!r}"
                )
            elif set(ts_enum) != set(oa_enum):
                union_drifts.append(
                    f"{ts_name}.{field_name}: openapi={sorted(oa_enum)} vs ts={sorted(ts_enum)}"
                )

    assert unmapped_ts_types == _CLIENT_ONLY_TYPES, (
        "Unexpected client-only or missing OpenAPI schema mappings: "
        f"{sorted(unmapped_ts_types ^ _CLIENT_ONLY_TYPES)}"
    )
    assert field_drifts == [], "Field drift detected:\n" + "\n".join(field_drifts)
    assert union_drifts == [], "Union drift detected:\n" + "\n".join(union_drifts)


def test_openapi_query_param_enums_match_typescript_unions() -> None:
    objects, unions, constants = _load_ts_contracts()
    spec = app.openapi()
    components: dict[str, Any] = spec["components"]["schemas"]
    paths: dict[str, Any] = spec["paths"]

    drifts: list[str] = []
    for ts_union_name, path, param_name in _QUERY_ENUM_TARGETS:
        ts_members = unions.get(ts_union_name)
        assert ts_members is not None, f"Missing TS union {ts_union_name}"
        params = paths[path]["get"]["parameters"]
        param_schema = next(p["schema"] for p in params if p["name"] == param_name)
        oa_members = _openapi_enum_values(param_schema, components)
        assert oa_members is not None, f"No enum on {path}?{param_name}"
        if set(ts_members) != set(oa_members):
            drifts.append(
                f"{ts_union_name} ({path}?{param_name}): "
                f"openapi={sorted(oa_members)} vs ts={sorted(ts_members)}"
            )

    # Also verify PriceInstrumentStatus.unmatched_split inline object mirrors UnmatchedSplitRead.
    split_expr = objects["PriceInstrumentStatus"]["unmatched_split"]
    brace_start = split_expr.find("{")
    assert brace_start != -1
    inner, _ = _extract_brace_block(split_expr, brace_start)
    inline_fields = set(_split_top_level_fields(inner))
    oa_split_fields = set(components["UnmatchedSplitRead"]["properties"])
    assert inline_fields == oa_split_fields
    assert _resolve_ts_union(
        objects["PriceProviderUpdateItem"]["provider"], objects, unions, constants
    ) == ["yahoo", "twelvedata"]
    assert drifts == [], "\n".join(drifts)

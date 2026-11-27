"""Conservative, label-based field suggestions for local V-SMART document intake."""
import re
from typing import Dict, Iterable, List, Tuple


VSMART_DOCUMENT_EXTENSIONS = frozenset({
    ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".csv", ".pptx",
    ".txt", ".rtf", ".png", ".jpg", ".jpeg",
})


def _clean(value: str) -> str:
    return " ".join(value.strip(" \t:;,.").split())


def _first(patterns: Iterable[str], text: str) -> str:
    for pattern in patterns:
        match = re.search(pattern, text, re.IGNORECASE | re.MULTILINE)
        if match:
            return _clean(match.group(1))
    return ""


def extract_vsmart_input_suggestions(text: str) -> Dict[str, str]:
    """Extract only explicitly labelled values or recognizable valve identifiers."""
    if not text.strip():
        return {}

    suggestions: Dict[str, str] = {}
    patterns = {
        "itemTag": (
            r"\b(?:valve\s*(?:tag|id)|item\s*(?:tag|no\.?|number)|tag\s*(?:no\.?|number))"
            r"\s*[:=#-]\s*([A-Z0-9][A-Z0-9._/-]{1,39})",
        ),
        "fluid": (
            r"\b(?:process\s*fluid|fluid|service\s*fluid)\s*[:=]\s*([^\r\n,;]{1,100})",
        ),
        "pipeSize": (
            r"\b(?:pipe\s*size|nominal\s*size)\s*[:=]\s*([^\r\n,;]{1,40})",
            r"\b((?:NPS\s*[:#-]?\s*\d+(?:\.\d+)?\s*(?:in(?:ch(?:es)?)?|\")?|"
            r"DN\s*[:#-]?\s*\d{2,4}))\b",
        ),
        "lineClass": (
            r"\b(?:piping\s+)?line\s+class\s*[:=]\s*([^\r\n,;]{1,80})",
        ),
        "designStandard": (
            r"\b(?:governing\s+)?(?:design\s*)?(?:standard|code)\s*[:=]\s*([^\r\n,;]{1,100})",
            r"\b((?:ASME\s+B16\.\d+(?:\.\d+)?|API\s+\d+[A-Z]?(?:\s+Edition\s+\d+)?))\b",
        ),
        "endConnection": (
            r"\b(?:end\s*connection|connection\s*type|end\s*connections?)\s*[:=]\s*([^\r\n,;]{1,80})",
        ),
        "requestedMaterial": (
            r"\b(?:body\s*(?:material|metallurgy)|material\s*grade|metallurgy|body\s*material)"
            r"\s*[:=]\s*([^\r\n,;]{1,100})",
        ),
        "requestedTrim": (
            r"\b(?:API\s+trim|trim\s*(?:no\.?|number|#)|trim)\s*[:=#-]\s*([A-Z0-9./-]{1,24})",
        ),
        "designPressure": (
            r"\bdesign\s+pressure\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(?:bar|kpa|psi)?",
        ),
        "operatingPressure": (
            r"\boperating\s+pressure\s*[:=]?\s*(-?\d+(?:\.\d+)?)\s*(?:bar|kpa|psi)?",
        ),
        "flowRate": (
            r"\b(?:process\s+)?flow\s+rate\s*[:=]\s*(\d+(?:\.\d+)?)",
        ),
        "flowUnit": (
            r"\b(?:process\s+)?flow\s+rate\s*[:=]\s*\d+(?:\.\d+)?\s*(m3/h|m³/h|l/s|gpm)\b",
        ),
        "lineVelocity": (
            r"\b(?:line\s+)?velocity\s*[:=]\s*([^\r\n,;]{1,60})",
        ),
        "specificGravity": (
            r"\b(?:specific\s+gravity|sg)\s*[:=]\s*(\d+(?:\.\d+)?)",
        ),
        "operatingTemperature": (
            r"\boperating\s+(?:temperature|temp)\s*[:=]?\s*(-?\d+(?:\.\d+)?)",
        ),
    }

    for key, candidates in patterns.items():
        value = _first(candidates, text)
        if value:
            suggestions[key] = value

    pressure_class = re.search(
        r"\b(?:ASME\s+)?class\s*[:#-]?\s*\d{2,4}\b",
        text,
        re.IGNORECASE,
    )
    if pressure_class:
        suggestions["pressureClass"] = _clean(pressure_class.group(0))

    design_range = re.search(
        r"\b(?:design|rated)\s*(?:temperature|temp)(?:\s+range)?\s*[:=]?\s*"
        r"(-?\d+(?:\.\d+)?)\s*°?\s*([CF])?\s*(?:to|[-–])\s*"
        r"(-?\d+(?:\.\d+)?)\s*°?\s*([CF])\b",
        text,
        re.IGNORECASE,
    )
    if design_range:
        suggestions["designTemperatureMin"] = design_range.group(1)
        suggestions["designTemperatureMax"] = design_range.group(3)
        unit = design_range.group(4) or design_range.group(2)
        if unit:
            suggestions["temperatureUnit"] = "°F" if unit.upper() == "F" else "°C"

    temperature_unit = re.search(
        r"\b(?:design|operating|rated)\s*(?:temperature|temp)[^\r\n]{0,80}\b(°?\s*[CF])\b",
        text,
        re.IGNORECASE,
    )
    if temperature_unit and "temperatureUnit" not in suggestions:
        suggestions["temperatureUnit"] = (
            "°F" if "F" in temperature_unit.group(1).upper() else "°C"
        )

    pressure_unit = re.search(
        r"\b(?:design|operating)\s+pressure[^\r\n]{0,40}\b(bar|kpa|psi)\s*\(g\)",
        text,
        re.IGNORECASE,
    )
    if pressure_unit:
        unit = pressure_unit.group(1).lower()
        suggestions["pressureUnit"] = {
            "bar": "bar(g)",
            "kpa": "kPa(g)",
            "psi": "psi(g)",
        }[unit]

    flow_unit = suggestions.get("flowUnit", "").casefold()
    if flow_unit:
        suggestions["flowUnit"] = {
            "m3/h": "m³/h",
            "m³/h": "m³/h",
            "l/s": "L/s",
            "gpm": "GPM",
        }[flow_unit]

    return suggestions


def merge_vsmart_input_suggestions(
    documents: Iterable[Tuple[str, str]],
) -> Tuple[Dict[str, str], List[str]]:
    """Combine file suggestions and omit fields that disagree across sources."""
    values: Dict[str, str] = {}
    conflicts = set()
    for _, text in documents:
        for key, value in extract_vsmart_input_suggestions(text).items():
            if key not in values:
                values[key] = value
            elif values[key].casefold() != value.casefold():
                conflicts.add(key)
    for key in conflicts:
        values.pop(key, None)
    return values, sorted(conflicts)

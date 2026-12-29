#!/usr/bin/env python3
"""Validate core contract examples against the core JSON Schemas.

Full Draft 2020-12 validation requires the third-party ``jsonschema`` package.
When it is available, this script builds a registry from ``core/schemas`` so
relative ``$ref`` values resolve locally. When it is not available, a small
built-in subset validator checks the keywords used by these schemas. The
fallback does not enforce ``format`` and is not a general JSON Schema
implementation.

Usage:
    python3 core/schemas/validate.py
    python3 core/schemas/validate.py --json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_SCHEMA_DIR = HERE
DEFAULT_EXAMPLES_DIR = HERE.parent / "examples"

# (relative example path, schema file, expected result, tokens that must appear
# in the failure output for an expected failure)
EXAMPLES = [
    ("builder-brief.valid.json", "task-brief.v1.1.json", "pass", ()),
    ("builder-handoff.valid.json", "handoff.v1.1.json", "pass", ()),
    ("builder-handoff.sha1.valid.json", "handoff.v1.1.json", "pass", ()),
    ("verifier-brief.valid.json", "task-brief.v1.1.json", "pass", ()),
    ("verifier-handoff.valid.json", "handoff.v1.1.json", "pass", ()),
    ("researcher-handoff.valid.json", "handoff.v1.1.json", "pass", ()),
    ("architect-handoff.valid.json", "handoff.v1.1.json", "pass", ()),
    ("invalid/missing-required.json", "task-brief.v1.1.json", "fail", ("worktree",)),
    (
        "invalid/blocked-without-reason.json",
        "handoff.v1.1.json",
        "fail",
        ("blocked_reason",),
    ),
    (
        "invalid/human-decision-without-interaction.json",
        "handoff.v1.1.json",
        "fail",
        ("interaction_required",),
    ),
    (
        "invalid/stale-epoch.json",
        "handoff.v1.1.json",
        "fail",
        ("constraint_epoch", "minimum"),
    ),
    (
        "invalid/bad-tree-hash.json",
        "handoff.v1.1.json",
        "fail",
        ("tree_hash",),
    ),
]

METADATA_KEYWORDS = {
    "$schema",
    "$id",
    "$comment",
    "$defs",
    "title",
    "description",
    "default",
    "examples",
    "format",
    "deprecated",
    "readOnly",
    "writeOnly",
}


class UnsupportedKeyword(Exception):
    """Raised when the fallback meets a JSON Schema keyword it does not handle."""


def load_json(path: Path):
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def preflight_schemas(schema_dir: Path) -> str | None:
    """Parse every schema JSON file and return an error message on failure."""
    for path in sorted(schema_dir.glob("*.json")):
        try:
            load_json(path)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            return f"{path}: {exc}"
    return None


def _format_pointer(pointer: str, token) -> str:
    if isinstance(token, int):
        return f"{pointer}[{token}]"
    if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", token):
        return f"{pointer}.{token}"
    return f"{pointer}[{token!r}]"


def _json_equal(left, right) -> bool:
    """Compare JSON values without Python's True == 1 coercion."""
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(
            _json_equal(a, b) for a, b in zip(left, right)
        )
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(
            _json_equal(left[key], right[key]) for key in left
        )
    return left == right


def _translate_pattern(pattern: str) -> str:
    r"""Translate ECMA-262 pattern anchors to Python regex semantics.

    JSON Schema patterns follow ECMA-262, where an unescaped ``$`` outside a
    character class matches only at the end of the string. In Python ``$``
    also matches before a trailing newline, so rewrite those anchors to
    ``\Z`` while preserving escaped dollars and character classes.
    """
    translated: list[str] = []
    in_class = False
    index = 0
    while index < len(pattern):
        char = pattern[index]
        if char == "\\":
            translated.append(char)
            index += 1
            if index < len(pattern):
                translated.append(pattern[index])
                index += 1
            continue
        if in_class:
            if char == "]":
                in_class = False
            translated.append(char)
            index += 1
            continue
        if char == "[":
            in_class = True
            translated.append(char)
            index += 1
            continue
        if char == "$":
            translated.append(r"\Z")
            index += 1
            continue
        translated.append(char)
        index += 1
    return "".join(translated)


class SubsetValidator:
    """Draft 2020-12 subset covering only the keywords used in core/schemas."""

    def __init__(self, schema_path: Path, schema_dir: Path):
        self.schema_dir = schema_dir.resolve()
        self.schema_path = schema_path.resolve()
        self._documents: dict[Path, dict] = {}
        self.root = self._load(self.schema_path)

    def _load(self, path: Path):
        path = path.resolve()
        if path not in self._documents:
            self._documents[path] = load_json(path)
        return self._documents[path]

    def validate(self, instance) -> list[tuple[str, str]]:
        errors: list[tuple[str, str]] = []
        self._check(instance, self.root, "$", self.schema_path, self.root, errors)
        return errors

    def _resolve_ref(self, ref: str, schema_file: Path, doc_root: dict):
        if ref.startswith("#"):
            file_path = schema_file
            document = doc_root
            fragment = ref[1:]
        else:
            file_part, _, fragment = ref.partition("#")
            candidate = (self.schema_dir / file_part).resolve()
            if candidate != self.schema_dir and self.schema_dir not in candidate.parents:
                raise UnsupportedKeyword(f"ref escapes schema dir: {ref}")
            file_path = candidate
            document = self._load(candidate)
        target = document
        if fragment:
            if not fragment.startswith("/"):
                raise UnsupportedKeyword(f"unsupported ref fragment: {ref}")
            for raw_token in fragment[1:].split("/"):
                token = raw_token.replace("~1", "/").replace("~0", "~")
                try:
                    target = target[token]
                except (KeyError, TypeError) as exc:
                    raise UnsupportedKeyword(f"unresolvable ref: {ref}") from exc
        return target, file_path, document

    def _valid(self, instance, schema, schema_file: Path, doc_root: dict) -> bool:
        errors: list[tuple[str, str]] = []
        self._check(instance, schema, "$", schema_file, doc_root, errors)
        return not errors

    def _check(
        self,
        instance,
        schema,
        pointer: str,
        schema_file: Path,
        doc_root: dict,
        errors: list[tuple[str, str]],
    ) -> None:
        if schema is True:
            return
        if schema is False:
            errors.append((pointer, "schema is false"))
            return
        if not isinstance(schema, dict):
            raise UnsupportedKeyword(f"schema at {pointer} is not an object")

        if "$ref" in schema:
            ref = schema["$ref"]
            target, target_file, target_root = self._resolve_ref(
                ref, schema_file, doc_root
            )
            self._check(instance, target, pointer, target_file, target_root, errors)

        for keyword, value in schema.items():
            if keyword == "$ref":
                continue
            if keyword in METADATA_KEYWORDS:
                continue

            if keyword == "type":
                allowed = value if isinstance(value, list) else [value]
                if not any(self._type_matches(instance, name) for name in allowed):
                    errors.append(
                        (
                            pointer,
                            f"{instance!r} is not of type "
                            + " or ".join(repr(name) for name in allowed),
                        )
                    )
            elif keyword == "required":
                if isinstance(instance, dict):
                    for name in value:
                        if name not in instance:
                            errors.append(
                                (pointer, f"'{name}' is a required property")
                            )
            elif keyword == "properties":
                if isinstance(instance, dict):
                    for name, subschema in value.items():
                        if name in instance:
                            self._check(
                                instance[name],
                                subschema,
                                _format_pointer(pointer, name),
                                schema_file,
                                doc_root,
                                errors,
                            )
            elif keyword == "additionalProperties":
                if isinstance(instance, dict):
                    known = set(schema.get("properties", {}))
                    extras = [key for key in instance if key not in known]
                    if value is False and extras:
                        rendered = ", ".join(repr(key) for key in extras)
                        errors.append(
                            (
                                pointer,
                                f"Additional properties are not allowed "
                                f"({rendered} was unexpected)",
                            )
                        )
                    elif isinstance(value, dict):
                        for key in extras:
                            self._check(
                                instance[key],
                                value,
                                _format_pointer(pointer, key),
                                schema_file,
                                doc_root,
                                errors,
                            )
            elif keyword == "enum":
                if not any(_json_equal(instance, candidate) for candidate in value):
                    errors.append(
                        (pointer, f"{instance!r} is not one of {value!r}")
                    )
            elif keyword == "const":
                if not _json_equal(instance, value):
                    errors.append((pointer, f"{value!r} was expected"))
            elif keyword == "pattern":
                if isinstance(instance, str) and re.search(
                    _translate_pattern(value), instance
                ) is None:
                    errors.append(
                        (pointer, f"{instance!r} does not match {value!r}")
                    )
            elif keyword == "minLength":
                if isinstance(instance, str) and len(instance) < value:
                    errors.append(
                        (
                            pointer,
                            f"{instance!r} is too short "
                            f"(minimum length is {value})",
                        )
                    )
            elif keyword == "maxLength":
                if isinstance(instance, str) and len(instance) > value:
                    errors.append(
                        (
                            pointer,
                            f"{instance!r} is too long "
                            f"(maximum length is {value})",
                        )
                    )
            elif keyword == "minItems":
                if isinstance(instance, list) and len(instance) < value:
                    errors.append(
                        (
                            pointer,
                            f"{instance!r} has fewer than {value} items",
                        )
                    )
            elif keyword == "minimum":
                if (
                    isinstance(instance, (int, float))
                    and not isinstance(instance, bool)
                    and instance < value
                ):
                    errors.append(
                        (
                            pointer,
                            f"{instance!r} is less than the minimum of {value!r}",
                        )
                    )
            elif keyword == "items":
                if isinstance(instance, list):
                    for index, item in enumerate(instance):
                        self._check(
                            item,
                            value,
                            _format_pointer(pointer, index),
                            schema_file,
                            doc_root,
                            errors,
                        )
            elif keyword == "allOf":
                for subschema in value:
                    self._check(
                        instance, subschema, pointer, schema_file, doc_root, errors
                    )
            elif keyword == "if":
                then_schema = schema.get("then")
                if then_schema is not None and self._valid(
                    instance, value, schema_file, doc_root
                ):
                    self._check(
                        instance,
                        then_schema,
                        pointer,
                        schema_file,
                        doc_root,
                        errors,
                    )
            elif keyword == "then":
                # Applied by the sibling "if" keyword when present.
                continue
            else:
                raise UnsupportedKeyword(f"keyword not supported: {keyword}")

    @staticmethod
    def _type_matches(instance, name: str) -> bool:
        if name == "object":
            return isinstance(instance, dict)
        if name == "array":
            return isinstance(instance, list)
        if name == "string":
            return isinstance(instance, str)
        if name == "integer":
            return isinstance(instance, int) and not isinstance(instance, bool)
        if name == "number":
            return isinstance(instance, (int, float)) and not isinstance(
                instance, bool
            )
        if name == "boolean":
            return isinstance(instance, bool)
        if name == "null":
            return instance is None
        raise UnsupportedKeyword(f"type not supported: {name}")


def _jsonschema_available() -> bool:
    try:
        import jsonschema  # noqa: F401
    except ImportError:
        return False
    return hasattr(jsonschema, "Draft202012Validator")


def build_jsonschema_validator(schema_path: Path, schema_dir: Path):
    import jsonschema

    documents = {
        path.name: load_json(path) for path in sorted(schema_dir.glob("*.json"))
    }
    root = documents[schema_path.name]

    try:
        from referencing import Registry, Resource
    except ImportError:
        store = {}
        for name, document in documents.items():
            store[name] = document
            identifier = document.get("$id")
            if identifier:
                store[identifier] = document
        resolver = jsonschema.RefResolver(
            base_uri=(schema_dir / schema_path.name).resolve().as_uri(),
            referrer=root,
            store=store,
        )
        return jsonschema.Draft202012Validator(root, resolver=resolver)

    resources = []
    for name, document in documents.items():
        resource = Resource.from_contents(document)
        identifier = document.get("$id")
        if identifier:
            resources.append((identifier, resource))
        resources.append(((schema_dir / name).resolve().as_uri(), resource))
    registry = Registry().with_resources(resources)
    return jsonschema.Draft202012Validator(root, registry=registry)


def jsonschema_errors(validator, instance) -> list[tuple[str, str]]:
    errors = []
    for error in validator.iter_errors(instance):
        path = "$" + "".join(
            f"[{part}]" if isinstance(part, int) else f".{part}"
            for part in error.absolute_path
        )
        errors.append((path, error.message))
    errors.sort()
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--json", action="store_true", help="emit a machine-readable report"
    )
    parser.add_argument(
        "--examples-dir",
        type=Path,
        default=DEFAULT_EXAMPLES_DIR,
        help=f"example directory (default: {DEFAULT_EXAMPLES_DIR})",
    )
    parser.add_argument(
        "--schema-dir",
        type=Path,
        default=DEFAULT_SCHEMA_DIR,
        help=f"schema directory (default: {DEFAULT_SCHEMA_DIR})",
    )
    args = parser.parse_args(argv)

    examples_dir = args.examples_dir.resolve()
    schema_dir = args.schema_dir.resolve()
    use_jsonschema = _jsonschema_available()
    validator_name = "jsonschema" if use_jsonschema else "builtin-subset"

    schema_error = preflight_schemas(schema_dir)
    if schema_error is not None:
        message = f"schema error: {schema_error}"
        if args.json:
            print(
                json.dumps(
                    {
                        "validator": validator_name,
                        "jsonschema_available": use_jsonschema,
                        "full_validation": use_jsonschema,
                        "ok": False,
                        "error": message,
                        "results": [],
                        "summary": {
                            "valid": 0,
                            "invalid": 0,
                            "unexpected": 0,
                            "total": 0,
                        },
                    },
                    indent=2,
                )
            )
        else:
            print(message, file=sys.stderr)
        return 1

    results = []
    for relative, schema_name, expected, reason_tokens in EXAMPLES:
        example_path = examples_dir / relative
        record = {
            "example": relative,
            "schema": schema_name,
            "expected": expected,
            "actual": None,
            "ok": False,
            "errors": [],
            "reason_matched": None,
        }
        try:
            if not example_path.exists():
                raise FileNotFoundError(f"example not found: {example_path}")
            schema_path = schema_dir / schema_name
            if not schema_path.exists():
                raise FileNotFoundError(f"schema not found: {schema_path}")
            if use_jsonschema:
                validator = build_jsonschema_validator(schema_path, schema_dir)
                errors = jsonschema_errors(validator, load_json(example_path))
            else:
                errors = SubsetValidator(schema_path, schema_dir).validate(
                    load_json(example_path)
                )
        except (OSError, ValueError, UnsupportedKeyword) as exc:
            record["actual"] = "error"
            record["errors"] = [["$", f"{type(exc).__name__}: {exc}"]]
            record["ok"] = False
            results.append(record)
            continue

        actual = "pass" if not errors else "fail"
        record["actual"] = actual
        record["errors"] = [list(error) for error in errors]
        if expected == "pass":
            record["ok"] = actual == "pass"
        else:
            combined = " ".join(f"{path} {message}" for path, message in errors).lower()
            matched = all(token.lower() in combined for token in reason_tokens)
            record["reason_matched"] = matched
            record["ok"] = actual == "fail" and matched
        results.append(record)

    unexpected = [record for record in results if not record["ok"]]
    valid_count = sum(1 for record in results if record["expected"] == "pass")
    invalid_count = sum(1 for record in results if record["expected"] == "fail")
    summary = {
        "valid": valid_count,
        "invalid": invalid_count,
        "unexpected": len(unexpected),
        "total": len(results),
    }

    if args.json:
        print(
            json.dumps(
                {
                    "validator": validator_name,
                    "jsonschema_available": use_jsonschema,
                    "full_validation": use_jsonschema,
                    "ok": not unexpected,
                    "results": results,
                    "summary": summary,
                    "note": (
                        "Full JSON Schema validation used."
                        if use_jsonschema
                        else "jsonschema is not installed; used the builtin subset "
                        "validator. Full Draft 2020-12 validation requires the "
                        "jsonschema package."
                    ),
                },
                indent=2,
            )
        )
        return 0 if not unexpected else 1

    print(f"Validator: {validator_name}")
    if not use_jsonschema:
        print(
            "WARNING: `jsonschema` is not installed. Full Draft 2020-12 "
            "validation is unavailable."
        )
        print(
            "         Using the builtin subset validator for the keywords used "
            "by core/schemas."
        )
    print()

    for record in results:
        if record["expected"] == "pass":
            if record["actual"] == "pass":
                print(f"PASS  {record['example']}  [{record['schema']}]")
            else:
                print(f"FAIL  {record['example']}  [{record['schema']}]")
                print("      expected pass")
                for path, message in record["errors"]:
                    print(f"      - {path}: {message}")
        else:
            if record["ok"]:
                print(
                    f"PASS  {record['example']}  [{record['schema']}] "
                    "failed as expected"
                )
                for path, message in record["errors"]:
                    print(f"      - {path}: {message}")
            else:
                if record["actual"] == "fail":
                    print(
                        f"FAIL  {record['example']}  [{record['schema']}] "
                        "failed, but not for the expected reason"
                    )
                else:
                    print(
                        f"FAIL  {record['example']}  [{record['schema']}] "
                        f"expected fail, got {record['actual']}"
                    )
                for path, message in record["errors"]:
                    print(f"      - {path}: {message}")

    print()
    print(
        f"Summary: {summary['valid']} valid, {summary['invalid']} invalid, "
        f"{summary['unexpected']} unexpected, {summary['total']} total"
    )
    if not use_jsonschema:
        print(
            "NOTE: run with `jsonschema` installed for full schema validation; "
            "the fallback does not enforce `format` or unsupported keywords."
        )
    return 0 if not unexpected else 1


if __name__ == "__main__":
    sys.exit(main())

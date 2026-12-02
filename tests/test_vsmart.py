import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server.vsmart_store import VSmartStore, evaluate_bids, validate_case_inputs
from server.vsmart_parser import (
    extract_vsmart_input_suggestions,
    merge_vsmart_input_suggestions,
)
from server.vsmart_ai import (
    VSmartDocumentAnalysis,
    VSmartEvidenceField,
    _normalize_fields,
)
from server.vsmart_catalog import (
    CatalogDocumentExtraction,
    VSmartCatalogStore,
    parse_catalog_csv,
    parse_catalog_document,
    _pdf_catalog_chunks,
    _split_catalog_text,
)


class VSmartTests(unittest.TestCase):
    def test_catalog_ai_schema_uses_fixed_specification_entries(self):
        schema = CatalogDocumentExtraction.model_json_schema()
        entries = schema["$defs"]["CatalogDocumentRecord"]["properties"]["specifications"]

        self.assertIn("items", entries)
        self.assertEqual(
            set(schema["$defs"]["CatalogSpecificationEvidence"]["properties"]),
            {"key", "value", "evidence"},
        )

        def assert_no_dynamic_additional_properties(value):
            if isinstance(value, dict):
                self.assertNotIn("additionalProperties", value)
                self.assertNotIn("maxItems", value)
                self.assertNotIn("maxLength", value)
                for child in value.values():
                    assert_no_dynamic_additional_properties(child)
            elif isinstance(value, list):
                for child in value:
                    assert_no_dynamic_additional_properties(child)

        assert_no_dynamic_additional_properties(schema)

    def test_catalog_text_chunks_preserve_all_content_with_bounded_sections(self):
        with patch("server.vsmart_catalog._MAX_CATALOG_CHUNK_CHARS", 8):
            chunks = _split_catalog_text(Path("datasheet.txt"), "A" * 20)

        self.assertEqual(
            [chunk[0].split("\n", 2)[-1] for chunk in chunks],
            ["A" * 8, "A" * 8, "A" * 4],
        )

    def test_scanned_pdf_pages_are_grouped_below_provider_image_limit(self):
        try:
            import pymupdf as fitz
        except ImportError:
            try:
                import fitz
            except ImportError:
                self.skipTest("PyMuPDF is not installed.")

        with TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            path = root / "scanned.pdf"
            with fitz.open() as document:
                for _ in range(25):
                    document.new_page(width=100, height=100)
                document.save(path)

            chunks = _pdf_catalog_chunks(path, root)

        self.assertEqual([len(chunk) for chunk in chunks], [12, 12, 1])

    def test_catalog_document_parsing_runs_once_per_chunk_and_maps_evidence(self):
        responses = [
            {
                "records": [{
                    "category": "Gate Valve",
                    "item_name": "Series A",
                    "specifications": [{
                        "key": "NPS",
                        "value": "NPS 6",
                        "evidence": "Nominal size: NPS 6",
                    }],
                }],
                "warnings": [],
            },
            {"records": [], "warnings": ["Second section had no product rows."]},
        ]
        with (
            patch(
                "server.vsmart_catalog._catalog_document_chunks",
                return_value=[["first section"], ["second section"]],
            ),
            patch("server.vsmart_catalog.ProviderClient") as provider_client,
        ):
            provider_client.return_value.model = "primary-model"
            provider_client.return_value.spec.fallback_models = ()
            provider_client.return_value.generate_json.side_effect = [
                json.dumps(response) for response in responses
            ]
            records, warnings = parse_catalog_document(
                Path("catalog.pdf"), "gemini", "test-key", None
            )

        self.assertEqual(provider_client.return_value.generate_json.call_count, 2)
        self.assertEqual(records[0]["specifications"], {"size": "NPS 6"})
        self.assertEqual(records[0]["evidence"], {"size": "Nominal size: NPS 6"})
        self.assertEqual(warnings, ["Second section had no product rows."])

    def test_catalog_document_parsing_falls_back_after_transient_model_failure(self):
        response = {
            "records": [{
                "category": "Gate Valve",
                "item_name": "Series A",
                "specifications": [{
                    "key": "NPS",
                    "value": "NPS 6",
                    "evidence": "Nominal size: NPS 6",
                }],
            }],
            "warnings": [],
        }
        with (
            patch(
                "server.vsmart_catalog._catalog_document_chunks",
                return_value=[["catalog section"]],
            ),
            patch("server.vsmart_catalog.ProviderClient") as provider_client,
        ):
            provider_client.return_value.model = "primary-model"
            provider_client.return_value.spec.fallback_models = ("fallback-model",)
            provider_client.return_value.generate_json.side_effect = [
                RuntimeError("503 UNAVAILABLE"),
                json.dumps(response),
            ]
            records, _ = parse_catalog_document(
                Path("catalog.pdf"), "gemini", "test-key", None
            )

        provider_client.assert_called_once_with(
            provider="gemini",
            api_key="test-key",
            model=None,
            timeout_ms=30000,
        )
        self.assertEqual(len(records), 1)
        self.assertEqual(
            [
                call.kwargs["model"]
                for call in provider_client.return_value.generate_json.call_args_list
            ],
            ["primary-model", "fallback-model"],
        )

    def test_catalog_document_parsing_skips_unavailable_fallback_models(self):
        response = {
            "records": [{
                "category": "Gate Valve",
                "item_name": "Series A",
                "specifications": [{
                    "key": "NPS",
                    "value": "NPS 6",
                    "evidence": "Nominal size: NPS 6",
                }],
            }],
            "warnings": [],
        }
        with (
            patch(
                "server.vsmart_catalog._catalog_document_chunks",
                return_value=[["catalog section"]],
            ),
            patch("server.vsmart_catalog.ProviderClient") as provider_client,
        ):
            provider_client.return_value.model = "primary-model"
            provider_client.return_value.spec.fallback_models = (
                "unavailable-model",
                "working-model",
            )
            provider_client.return_value.generate_json.side_effect = [
                RuntimeError("503 UNAVAILABLE"),
                RuntimeError(
                    "404 NOT_FOUND models/unavailable-model is not found for API version v1."
                ),
                json.dumps(response),
            ]
            records, _ = parse_catalog_document(
                Path("catalog.pdf"), "gemini", "test-key", None
            )

        self.assertEqual(len(records), 1)
        self.assertEqual(
            [
                call.kwargs["model"]
                for call in provider_client.return_value.generate_json.call_args_list
            ],
            ["primary-model", "unavailable-model", "working-model"],
        )

    def test_catalog_document_parsing_keeps_successful_chunks_after_transient_failure(self):
        response = {
            "records": [{
                "category": "Gate Valve",
                "item_name": "Series A",
                "specifications": [{
                    "key": "NPS",
                    "value": "NPS 6",
                    "evidence": "Nominal size: NPS 6",
                }],
            }],
            "warnings": [],
        }
        with (
            patch(
                "server.vsmart_catalog._catalog_document_chunks",
                return_value=[["first section"], ["second section"]],
            ),
            patch("server.vsmart_catalog.ProviderClient") as provider_client,
        ):
            provider_client.return_value.model = "primary-model"
            provider_client.return_value.spec.fallback_models = ()
            provider_client.return_value.generate_json.side_effect = [
                json.dumps(response),
                RuntimeError("503 UNAVAILABLE"),
            ]
            records, warnings = parse_catalog_document(
                Path("catalog.pdf"), "gemini", "test-key", None
            )

        self.assertEqual(len(records), 1)
        self.assertEqual(len(warnings), 1)
        self.assertIn("Section 2/2 was skipped", warnings[0])

    def test_catalog_csv_import_normalizes_spec_headers_and_keeps_source_evidence(self):
        with TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "valves.csv"
            path.write_text(
                "Category,Item Name,NPS,ASME Class,End Connection,Body Material\n"
                "Gate Valve,Gate valve record,NPS 6,300,RF,A216 WCB\n",
                encoding="utf-8",
            )

            records = parse_catalog_csv(path)

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["category"], "Gate Valve")
        self.assertEqual(records[0]["specifications"]["size"], "NPS 6")
        self.assertEqual(records[0]["specifications"]["pressure_class"], "300")
        self.assertEqual(records[0]["specifications"]["end_connection"], "RF")
        self.assertEqual(records[0]["evidence"]["body_material"], "Body Material: A216 WCB")

    def test_shared_catalog_matches_explicit_fields_and_retains_then_cleans_source(self):
        with TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "catalog"
            source = Path(temp_dir) / "source.csv"
            source.write_text("source data", encoding="utf-8")
            store = VSmartCatalogStore(root)
            record = {
                "category": "Gate Valve",
                "item_name": "Catalog row 1",
                "specifications": {
                    "size": "NPS 6",
                    "pressure_class": "300",
                    "end_connection": "RF",
                    "body_material": "A216 WCB",
                    "manufacturer": "Example manufacturer",
                    "model": "Series 1",
                },
                "evidence": {},
                "source_file": source.name,
            }

            saved = store.add_records([record], {source.name: source}, "catalog-user")
            matches = store.matching_records("valve", {
                "pipe_size": "NPS 6",
                "asme_class": "300",
                "connection": "RF",
                "body material": "A216 WCB",
            })
            differing = store.matching_records("valve", {
                "pressure_class": "600",
            })

            self.assertEqual(saved["added"], 1)
            self.assertTrue(matches[0]["exact_match"])
            self.assertEqual(len(matches[0]["matched_fields"]), 4)
            self.assertEqual(matches[0]["candidate"]["item_name"], "Catalog candidate")
            self.assertNotIn("manufacturer", matches[0]["candidate"]["specifications"])
            self.assertNotIn("model", matches[0]["candidate"]["specifications"])
            self.assertFalse(differing[0]["exact_match"])
            self.assertEqual(differing[0]["different_fields"][0]["catalog_value"], "300")

            source_id = saved["records"][0]["source_file_id"]
            self.assertTrue(store.source_file(source_id)[0].is_file())
            duplicate = store.add_records([record], {source.name: source}, "other-user")
            self.assertEqual(duplicate["added"], 0)
            self.assertEqual(duplicate["skipped_duplicates"], 1)
            self.assertTrue(store.delete_record(saved["records"][0]["id"]))
            self.assertIsNone(store.source_file(source_id))

    def test_ai_field_normalization_requires_uploaded_sources_and_preserves_units(self):
        parsed = VSmartDocumentAnalysis(fields={
            "flowRate": VSmartEvidenceField(
                value="120 m3/h",
                evidence="Flow rate: 120 m3/h",
                source_file="datasheet.pdf",
            ),
            "designPressure": VSmartEvidenceField(
                value="50 bar(g)",
                evidence="Design pressure: 50 bar(g)",
                source_file="datasheet.pdf",
            ),
            "temperatureUnit": VSmartEvidenceField(
                value="°C",
                evidence="Design temperature: -20 to 180 °C",
                source_file="datasheet.pdf",
            ),
            "lineClass": VSmartEvidenceField(
                value="P-16A",
                evidence="Line class: P-16A",
                source_file="not-uploaded.pdf",
            ),
            "pressureClass": VSmartEvidenceField(
                value="Class 600",
                evidence="Class 600",
                source_file="datasheet.pdf",
            ),
        })

        fields = _normalize_fields(parsed, ["datasheet.pdf"])

        self.assertEqual(fields["flowRate"]["value"], "120")
        self.assertEqual(fields["flowUnit"]["value"], "m³/h")
        self.assertEqual(fields["designPressure"]["value"], "50")
        self.assertEqual(fields["pressureUnit"]["value"], "bar(g)")
        self.assertEqual(fields["temperatureUnit"]["value"], "°C")
        self.assertNotIn("lineClass", fields)
        self.assertEqual(fields["pressureClass"]["value"], "Class 600")

    def test_ai_field_normalization_does_not_assume_bare_pressure_is_gauge(self):
        parsed = VSmartDocumentAnalysis(fields={
            "operatingPressure": VSmartEvidenceField(
                value="12 bar",
                evidence="Operating pressure: 12 bar",
                source_file="datasheet.pdf",
            ),
            "pressureUnit": VSmartEvidenceField(
                value="bar",
                evidence="Operating pressure: 12 bar",
                source_file="datasheet.pdf",
            ),
        })

        fields = _normalize_fields(parsed, ["datasheet.pdf"])

        self.assertEqual(fields["operatingPressure"]["value"], "12")
        self.assertNotIn("pressureUnit", fields)

    def test_document_parser_extracts_labeled_valve_specifications(self):
        suggestions = extract_vsmart_input_suggestions(
            "Valve Tag: XV-204\n"
            "Process Fluid: Natural Gas\n"
            "Pipe Size: NPS 2 in\n"
            "Piping Line Class: P-16A\n"
            "Standard: ASME B16.34\n"
            "End Connection: RF\n"
            "Body Material: ASTM A216 WCB\n"
            "API Trim: 8\n"
            "ASME Class 300\n"
            "Design Pressure: 50 bar(g)\n"
            "Flow Rate: 120 m3/h\n"
            "Line Velocity: 6 m/s\n"
            "Design Temperature: -20 to 180 °C\n"
        )

        self.assertEqual(suggestions["itemTag"], "XV-204")
        self.assertEqual(suggestions["fluid"], "Natural Gas")
        self.assertEqual(suggestions["pipeSize"], "NPS 2 in")
        self.assertEqual(suggestions["lineClass"], "P-16A")
        self.assertEqual(suggestions["designStandard"], "ASME B16.34")
        self.assertEqual(suggestions["endConnection"], "RF")
        self.assertEqual(suggestions["requestedMaterial"], "ASTM A216 WCB")
        self.assertEqual(suggestions["requestedTrim"], "8")
        self.assertEqual(suggestions["pressureClass"], "ASME Class 300")
        self.assertEqual(suggestions["designPressure"], "50")
        self.assertEqual(suggestions["flowRate"], "120")
        self.assertEqual(suggestions["flowUnit"], "m³/h")
        self.assertEqual(suggestions["lineVelocity"], "6 m/s")
        self.assertEqual(suggestions["designTemperatureMin"], "-20")
        self.assertEqual(suggestions["designTemperatureMax"], "180")
        self.assertEqual(suggestions["temperatureUnit"], "°C")
        self.assertEqual(suggestions["pressureUnit"], "bar(g)")

    def test_document_parser_omits_fields_with_conflicting_file_values(self):
        merged, conflicts = merge_vsmart_input_suggestions([
            ("first.txt", "Pipe Size: NPS 2 in\nDesign Pressure: 20 bar(g)"),
            ("second.txt", "Pipe Size: NPS 3 in\nDesign Pressure: 20 bar(g)"),
        ])

        self.assertEqual(merged, {"designPressure": "20", "pressureUnit": "bar(g)"})
        self.assertEqual(conflicts, ["pipeSize"])

    def test_document_parser_returns_no_suggestions_for_unlabeled_text(self):
        self.assertEqual(
            extract_vsmart_input_suggestions(
                "A stainless steel valve is required for high pressure service."
            ),
            {},
        )

    def test_case_storage_is_owner_scoped_and_audited(self):
        with TemporaryDirectory() as temp_dir, patch(
            "server.vsmart_store.VSMART_ROOT", Path(temp_dir)
        ):
            store = VSmartStore()
            created = store.create("owner-1", "buyer", {"itemTag": "XV-1"})
            updated = store.update(
                created["id"],
                "owner-1",
                "buyer",
                {"title": "Valve case"},
                detail="Case title changed.",
            )

            self.assertEqual(updated["title"], "Valve case")
            self.assertEqual(len(updated["audit"]), 2)
            self.assertIsNone(store.get(created["id"], "owner-2"))

    def test_input_validation_checks_operating_envelopes(self):
        valid = {
            "itemTag": "XV-1",
            "fluid": "water",
            "pipeSize": "2 in",
            "service": "Isolation",
            "designStandard": "API 6D, project edition",
            "endConnection": "RF",
            "designPressure": "20",
            "operatingPressure": "15",
            "designTemperatureMin": "-10",
            "designTemperatureMax": "100",
            "operatingTemperature": "80",
            "quantity": "1",
            "sour": False,
        }
        self.assertEqual(validate_case_inputs(valid), [])

        invalid = {**valid, "designPressure": "10", "operatingTemperature": "110"}
        errors = validate_case_inputs(invalid)
        self.assertTrue(any("Design pressure" in error for error in errors))
        self.assertTrue(any("Operating temperature" in error for error in errors))

    def test_failed_mandatory_gate_excludes_bid_from_ranking(self):
        bids = [
            {
                "vendor": "Eligible vendor",
                "currency": "MYR",
                "price": "1000",
                "lead_weeks": "4",
                "technical_score": "90",
                "capability_score": "80",
                "mandatory_gates": {
                    "technical": "pass",
                    "certifications": "pass",
                    "commercial": "pass",
                },
            },
            {
                "vendor": "Cheaper non-compliant vendor",
                "currency": "MYR",
                "price": "500",
                "lead_weeks": "2",
                "technical_score": "100",
                "capability_score": "100",
                "mandatory_gates": {
                    "technical": "fail",
                    "certifications": "pass",
                    "commercial": "pass",
                },
            },
        ]
        result = evaluate_bids(
            bids,
            {"technical": 40, "price": 30, "lead_time": 20, "capability": 10},
        )

        self.assertEqual(result["recommendation"], "Eligible vendor")
        self.assertEqual([row["vendor"] for row in result["ranking"]], ["Eligible vendor"])
        self.assertEqual(result["bids"][1]["eligibility"], "non_compliant")

    def test_mixed_currency_bids_are_not_ranked(self):
        bids = [
            {
                "vendor": "MYR bid",
                "currency": "MYR",
                "price": "100",
                "lead_weeks": "4",
                "technical_score": "90",
                "capability_score": "80",
                "mandatory_gates": {"technical": "pass", "certifications": "pass"},
            },
            {
                "vendor": "USD bid",
                "currency": "USD",
                "price": "50",
                "lead_weeks": "3",
                "technical_score": "90",
                "capability_score": "80",
                "mandatory_gates": {"technical": "pass", "certifications": "pass"},
            },
        ]
        result = evaluate_bids(
            bids,
            {"technical": 40, "price": 30, "lead_time": 20, "capability": 10},
        )

        self.assertIsNone(result["recommendation"])
        self.assertIn("different currencies", result["warning"])
        self.assertTrue(all(row["eligibility"] == "review_required" for row in result["bids"]))


if __name__ == "__main__":
    unittest.main()

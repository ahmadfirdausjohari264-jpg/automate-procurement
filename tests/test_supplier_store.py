import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from server.supplier_store import SupplierStore, extract_business_scope_tags


class SupplierStoreTagTests(unittest.TestCase):
    def test_extracts_configured_engineering_tags(self):
        self.assertEqual(
            extract_business_scope_tags(
                "Water works valves, resilient seated gate valves, air release valves, "
                "check valves, and municipal fittings"
            ),
            [
                "water-works-valves",
                "valves",
                "gate-valves",
                "resilient-seated",
                "air-release-valves",
                "check-valves",
                "municipal-fittings",
                "fittings",
            ],
        )
        self.assertEqual(
            extract_business_scope_tags(
                "Supply of industrial valves / pipeline strainers & butt weld fittings"
            ),
            ["industrial-valves", "valves", "strainers", "pipeline", "butt-weld", "fittings"],
        )
        self.assertEqual(
            extract_business_scope_tags(
                "Severe service control valves, services for oil & gas \u2022 E&I maintenance"
            ),
            ["severe-service-control-valves", "oil", "gas", "maintenance"],
        )

    def test_normalizes_array_and_legacy_string_tags(self):
        with TemporaryDirectory() as temp_dir:
            store = SupplierStore(Path(temp_dir) / "suppliers.json")
            supplier = store.add({
                "company_name": "Valve Supplier",
                "tags": [" Valve-Supplier ", "ASME-300!", "OIL AND GAS", "valve-supplier"],
            })

            self.assertEqual(
                supplier["tags"],
                ["valve-supplier", "asme-300", "oil and gas"],
            )

            legacy_path = Path(temp_dir) / "legacy.json"
            legacy_path.write_text(json.dumps([{
                "id": "legacy",
                "company_name": "Legacy Supplier",
                "tags": " VALVES, Actuators ; oil and gas! ",
            }]), encoding="utf-8")
            legacy_supplier = SupplierStore(legacy_path).get("legacy")

            self.assertEqual(
                legacy_supplier["tags"],
                ["valves", "actuators", "oil and gas"],
            )

    def test_normalized_tags_persist_as_arrays(self):
        with TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "suppliers.json"
            store = SupplierStore(path)
            created = store.add({"company_name": "Supplier", "tags": "valve, actuator"})

            reloaded = SupplierStore(path).get(created["id"])

            self.assertEqual(reloaded["tags"], ["valve", "actuator"])
            stored = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(stored[0]["tags"], ["valve", "actuator"])

    def test_migrates_all_scope_tags_once_and_preserves_manual_removal(self):
        with TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "suppliers.json"
            path.write_text(json.dumps([
                {
                    "id": "water-valves",
                    "company_name": "Water Valves",
                    "business_scope": "Water works valves, air release valves",
                    "tags": ["buyer-added"],
                    "owner": "",
                },
                {
                    "id": "industrial-valves",
                    "company_name": "Industrial Valves",
                    "business_scope": "Supply of industrial valves, pipeline strainers",
                    "tags": [],
                    "owner": "",
                },
            ]), encoding="utf-8")
            store = SupplierStore(path)

            self.assertEqual(store.migrate_business_scope_tags(), 2)
            self.assertEqual(
                store.get("water-valves")["tags"],
                ["buyer-added", "water-works-valves", "valves", "air-release-valves"],
            )
            self.assertEqual(
                store.get("industrial-valves")["tags"],
                ["industrial-valves", "valves", "strainers", "pipeline"],
            )
            self.assertNotIn("_scope_tags_migrated", store.get("water-valves"))

            store.update("water-valves", {"tags": ["buyer-added"]})
            reloaded = SupplierStore(path)
            self.assertEqual(reloaded.migrate_business_scope_tags(), 0)
            self.assertEqual(reloaded.get("water-valves")["tags"], ["buyer-added"])
            changed = reloaded.update(
                "water-valves",
                {"business_scope": "Check valves", "tags": ["buyer-added"]},
            )
            self.assertEqual(changed["tags"], ["buyer-added", "check-valves"])

    def test_new_suppliers_derive_tags_from_scope(self):
        with TemporaryDirectory() as temp_dir:
            store = SupplierStore(Path(temp_dir) / "suppliers.json")
            supplier = store.add({
                "company_name": "Industrial Supplier",
                "business_scope": "Supply of industrial valves",
            })

            self.assertEqual(supplier["tags"], ["industrial-valves", "valves"])

    def test_list_returns_suppliers_from_all_owners(self):
        with TemporaryDirectory() as temp_dir:
            store = SupplierStore(Path(temp_dir) / "suppliers.json")
            store.add({"company_name": "First Supplier"}, owner="user-one")
            store.add({"company_name": "Second Supplier"}, owner="user-two")

            self.assertEqual(
                {supplier["company_name"] for supplier in store.list()},
                {"First Supplier", "Second Supplier"},
            )


if __name__ == "__main__":
    unittest.main()

from fastapi.testclient import TestClient


def _sample_fields():
    return [
        {"id": "cgpa", "label": "CGPA", "type": "number", "required": True},
        {
            "id": "hostel_block",
            "label": "Hostel Block",
            "type": "select",
            "required": True,
            "options": ["Amber", "Garnet"],
        },
        {"id": "is_scholar", "label": "Day Scholar", "type": "checkbox", "required": False},
        {"id": "id_card", "label": "ID Card", "type": "file", "required": True},
    ]


def _create_draft(
    client: TestClient,
    headers: dict[str, str],
    *,
    title: str = "Scholarship Form",
    fields_schema=None,
    target_departments=None,
    target_years=None,
):
    payload = {
        "title": title,
        "description": "Test form description",
        "fields_schema": _sample_fields() if fields_schema is None else fields_schema,
        "target_departments": target_departments,
        "target_years": target_years,
    }
    return client.post("/api/forms", headers=headers, json=payload)


def test_forms_offices_dropdown_excludes_inactive_and_blocks_students(
    client: TestClient,
    dept_office_bundle,
    office_factory,
    student_bundle,
    admin_headers: dict[str, str],
):
    active_dept, _, office_headers = dept_office_bundle
    inactive_office, _, _ = office_factory(office_type="ADMIN_OFFICE", is_active=False)
    _, student_headers = student_bundle

    # Students blocked -> 403
    assert client.get("/api/forms/offices", headers=student_headers).status_code == 403

    # Office & Admin allowed -> 200, inactive excluded
    for headers in (office_headers, admin_headers):
        resp = client.get("/api/forms/offices", headers=headers)
        assert resp.status_code == 200
        ids = {o["id"] for o in resp.json()}
        assert active_dept.id in ids
        assert inactive_office.id not in ids


def test_draft_form_crud_and_delete_with_workflow_children(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle

    # POST /api/forms -> 201
    r_create = _create_draft(
        client,
        headers_a,
        title="Draft CRUD Form",
        target_departments=[dept_a.id],
        target_years=[2, 3],
    )
    assert r_create.status_code == 201
    form = r_create.json()
    form_id = form["id"]
    assert form["is_published"] is False
    assert form["issued_by_office_id"] == dept_a.id
    assert len(form["fields_schema"]) == 4

    # GET /api/forms -> 200
    r_list = client.get("/api/forms", headers=headers_a)
    assert r_list.status_code == 200
    assert any(item["id"] == form_id for item in r_list.json())

    # GET /api/forms/{id} -> 200
    r_detail = client.get(f"/api/forms/{form_id}", headers=headers_a)
    assert r_detail.status_code == 200
    assert r_detail.json()["title"] == "Draft CRUD Form"

    # PUT /api/forms/{id} -> 200
    r_update = client.put(
        f"/api/forms/{form_id}",
        headers=headers_a,
        json={
            "title": "Updated Draft Form",
            "description": "Updated desc",
            "fields_schema": _sample_fields(),
            "target_departments": [dept_a.id, dept_b.id],
            "target_years": [2],
        },
    )
    assert r_update.status_code == 200
    assert r_update.json()["title"] == "Updated Draft Form"
    assert r_update.json()["target_departments"] == sorted([dept_a.id, dept_b.id])

    # Save workflow children on draft
    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "start_node", "node_type": "START"},
                {"client_id": "dept_step", "node_type": "OFFICE", "office_id": dept_b.id},
                {"client_id": "end_node", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "start_node", "target_client_id": "dept_step"},
                {"source_client_id": "dept_step", "target_client_id": "end_node"},
            ],
        },
    )
    assert r_wf.status_code == 200
    assert len(r_wf.json()["nodes"]) == 3
    assert len(r_wf.json()["edges"]) == 2

    # DELETE /api/forms/{id} with saved workflow children -> 204 (no StaleDataError)
    r_delete = client.delete(f"/api/forms/{form_id}", headers=headers_a)
    assert r_delete.status_code == 204

    assert client.get(f"/api/forms/{form_id}", headers=headers_a).status_code == 404


def test_cross_office_idor_blocks(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
):
    _, _, headers_a = dept_office_bundle
    dept_b, _, headers_b = second_office_bundle

    r_create = _create_draft(client, headers_a, title="Office A Form")
    assert r_create.status_code == 201
    form_id = r_create.json()["id"]

    assert client.get(f"/api/forms/{form_id}", headers=headers_b).status_code == 403
    assert (
        client.put(
            f"/api/forms/{form_id}",
            headers=headers_b,
            json={"title": "Hijack", "fields_schema": _sample_fields()},
        ).status_code
        == 403
    )
    assert (
        client.put(
            f"/api/forms/{form_id}/workflow",
            headers=headers_b,
            json={
                "nodes": [
                    {"client_id": "s", "node_type": "START"},
                    {"client_id": "o", "node_type": "OFFICE", "office_id": dept_b.id},
                    {"client_id": "e", "node_type": "END"},
                ],
                "edges": [
                    {"source_client_id": "s", "target_client_id": "o"},
                    {"source_client_id": "o", "target_client_id": "e"},
                ],
            },
        ).status_code
        == 403
    )
    assert client.post(f"/api/forms/{form_id}/publish", headers=headers_b).status_code == 403
    assert client.delete(f"/api/forms/{form_id}", headers=headers_b).status_code == 403


def test_dag_validation_failures(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
    office_factory,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    inactive_office, _, _ = office_factory(office_type="ADMIN_OFFICE", is_active=False)

    form_id = _create_draft(client, headers_a).json()["id"]

    # 1. Cycle -> 400
    r_cycle = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                {"client_id": "n2", "node_type": "OFFICE", "office_id": dept_b.id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "s", "target_client_id": "n1"},
                {"source_client_id": "n1", "target_client_id": "n2"},
                {"source_client_id": "n2", "target_client_id": "n1"},
                {"source_client_id": "n2", "target_client_id": "e"},
            ],
        },
    )
    assert r_cycle.status_code == 400
    assert "cycle" in r_cycle.json()["detail"].lower()

    # 2. Missing fallback edge naming real client_id -> 400
    r_missing_fallback = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "start_client", "node_type": "START"},
                {"client_id": "dean_review_node", "node_type": "OFFICE", "office_id": dept_a.id},
                {"client_id": "end_client", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "start_client", "target_client_id": "dean_review_node"},
                {
                    "source_client_id": "dean_review_node",
                    "target_client_id": "end_client",
                    "priority": 1,
                    "condition": {"field": "cgpa", "op": ">=", "value": 8},
                },
            ],
        },
    )
    assert r_missing_fallback.status_code == 400
    assert "dean_review_node" in r_missing_fallback.json()["detail"]

    # 3. Duplicate conditional priority -> 422
    r_dup_prio = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                {"client_id": "n2", "node_type": "OFFICE", "office_id": dept_b.id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {
                    "source_client_id": "s",
                    "target_client_id": "n1",
                    "priority": 1,
                    "condition": {"field": "cgpa", "op": ">=", "value": 8},
                },
                {
                    "source_client_id": "s",
                    "target_client_id": "n2",
                    "priority": 1,
                    "condition": {"field": "cgpa", "op": "<", "value": 8},
                },
                {"source_client_id": "s", "target_client_id": "e"},
                {"source_client_id": "n1", "target_client_id": "e"},
                {"source_client_id": "n2", "target_client_id": "e"},
            ],
        },
    )
    assert r_dup_prio.status_code == 422

    # 4. Inactive office -> 400
    r_inactive_office = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "n1", "node_type": "OFFICE", "office_id": inactive_office.id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {"source_client_id": "s", "target_client_id": "n1"},
                {"source_client_id": "n1", "target_client_id": "e"},
            ],
        },
    )
    assert r_inactive_office.status_code == 400

    def _put_condition(cond):
        return client.put(
            f"/api/forms/{form_id}/workflow",
            headers=headers_a,
            json={
                "nodes": [
                    {"client_id": "s", "node_type": "START"},
                    {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                    {"client_id": "e", "node_type": "END"},
                ],
                "edges": [
                    {
                        "source_client_id": "s",
                        "target_client_id": "n1",
                        "priority": 1,
                        "condition": cond,
                    },
                    {"source_client_id": "s", "target_client_id": "e"},
                    {"source_client_id": "n1", "target_client_id": "e"},
                ],
            },
        )

    # 5a. Unknown field -> 400
    assert _put_condition({"field": "nonexistent", "op": "==", "value": "x"}).status_code == 400
    # 5b. File field -> 400
    assert _put_condition({"field": "id_card", "op": "==", "value": "doc.pdf"}).status_code == 400
    # 5c. Wrong-type conditions -> 400 (schema-valid, type-mismatched) and 422 (schema-invalid)
    assert _put_condition({"field": "cgpa", "op": "==", "value": "nine"}).status_code == 400
    assert _put_condition({"field": "is_scholar", "op": "==", "value": "yes"}).status_code == 400
    assert _put_condition({"field": "hostel_block", "op": ">", "value": 5}).status_code == 400
    assert _put_condition({"field": "cgpa", "op": ">", "value": "nine"}).status_code == 422
    # 5d. Invalid select option -> 400
    assert _put_condition({"field": "hostel_block", "op": "==", "value": "Opal"}).status_code == 400


def test_stale_field_publish_guard_and_post_publish_immutability(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle

    form_id = _create_draft(client, headers_a).json()["id"]

    # Save valid conditional workflow referencing 'cgpa' and 'student.academic_year'
    r_wf = client.put(
        f"/api/forms/{form_id}/workflow",
        headers=headers_a,
        json={
            "nodes": [
                {"client_id": "s", "node_type": "START"},
                {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                {"client_id": "n2", "node_type": "OFFICE", "office_id": dept_b.id},
                {"client_id": "e", "node_type": "END"},
            ],
            "edges": [
                {
                    "source_client_id": "s",
                    "target_client_id": "n1",
                    "priority": 1,
                    "condition": {"field": "cgpa", "op": ">=", "value": 8.0},
                },
                {
                    "source_client_id": "s",
                    "target_client_id": "n2",
                    "priority": 2,
                    "condition": {"field": "student.academic_year", "op": "==", "value": 4},
                },
                {"source_client_id": "s", "target_client_id": "e"},
                {"source_client_id": "n1", "target_client_id": "e"},
                {"source_client_id": "n2", "target_client_id": "e"},
            ],
        },
    )
    assert r_wf.status_code == 200

    # Remove 'cgpa' from fields_schema -> publish must fail with 400
    remaining_fields = [f for f in _sample_fields() if f["id"] != "cgpa"]
    assert (
        client.put(
            f"/api/forms/{form_id}",
            headers=headers_a,
            json={"title": "Scholarship Form", "fields_schema": remaining_fields},
        ).status_code
        == 200
    )
    r_stale_pub = client.post(f"/api/forms/{form_id}/publish", headers=headers_a)
    assert r_stale_pub.status_code == 400
    assert "cgpa" in r_stale_pub.json()["detail"]

    # Restore 'cgpa' and publish -> 200
    assert (
        client.put(
            f"/api/forms/{form_id}",
            headers=headers_a,
            json={"title": "Scholarship Form", "fields_schema": _sample_fields()},
        ).status_code
        == 200
    )
    r_pub = client.post(f"/api/forms/{form_id}/publish", headers=headers_a)
    assert r_pub.status_code == 200
    assert r_pub.json()["is_published"] is True

    # Post-publish immutability -> 409 on PUT, workflow PUT, DELETE, double POST /publish
    assert (
        client.put(
            f"/api/forms/{form_id}",
            headers=headers_a,
            json={"title": "Mutated", "fields_schema": _sample_fields()},
        ).status_code
        == 409
    )
    assert (
        client.put(
            f"/api/forms/{form_id}/workflow",
            headers=headers_a,
            json={
                "nodes": [
                    {"client_id": "s", "node_type": "START"},
                    {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                    {"client_id": "e", "node_type": "END"},
                ],
                "edges": [
                    {"source_client_id": "s", "target_client_id": "n1"},
                    {"source_client_id": "n1", "target_client_id": "e"},
                ],
            },
        ).status_code
        == 409
    )
    assert client.delete(f"/api/forms/{form_id}", headers=headers_a).status_code == 409
    assert client.post(f"/api/forms/{form_id}/publish", headers=headers_a).status_code == 409


def test_student_eligibility_filtering(
    client: TestClient,
    dept_office_bundle,
    second_office_bundle,
    student_bundle,
):
    dept_a, _, headers_a = dept_office_bundle
    dept_b, _, _ = second_office_bundle
    _, student_headers = student_bundle  # dept_a, academic_year=2

    def _publish_with_targets(title: str, target_depts, target_years) -> int:
        fid = _create_draft(
            client,
            headers_a,
            title=title,
            target_departments=target_depts,
            target_years=target_years,
        ).json()["id"]
        assert (
            client.put(
                f"/api/forms/{fid}/workflow",
                headers=headers_a,
                json={
                    "nodes": [
                        {"client_id": "s", "node_type": "START"},
                        {"client_id": "n1", "node_type": "OFFICE", "office_id": dept_a.id},
                        {"client_id": "e", "node_type": "END"},
                    ],
                    "edges": [
                        {"source_client_id": "s", "target_client_id": "n1"},
                        {"source_client_id": "n1", "target_client_id": "e"},
                    ],
                },
            ).status_code
            == 200
        )
        assert client.post(f"/api/forms/{fid}/publish", headers=headers_a).status_code == 200
        return fid

    eligible_id = _publish_with_targets("Eligible Form", [dept_a.id], [2])
    open_all_id = _publish_with_targets("Open To All", None, None)
    wrong_dept_id = _publish_with_targets("Wrong Dept", [dept_b.id], [2])
    wrong_year_id = _publish_with_targets("Wrong Year", [dept_a.id], [4])
    draft_id = _create_draft(
        client,
        headers_a,
        title="Unpublished Draft",
        target_departments=[dept_a.id],
        target_years=[2],
    ).json()["id"]

    r_list = client.get("/api/student/forms", headers=student_headers)
    assert r_list.status_code == 200
    listed_ids = {item["id"] for item in r_list.json()}

    assert eligible_id in listed_ids
    assert open_all_id in listed_ids
    assert wrong_dept_id not in listed_ids
    assert wrong_year_id not in listed_ids
    assert draft_id not in listed_ids

    r_eligible_detail = client.get(
        f"/api/student/forms/{eligible_id}", headers=student_headers
    )
    assert r_eligible_detail.status_code == 200
    assert r_eligible_detail.json()["id"] == eligible_id

    assert (
        client.get(f"/api/student/forms/{wrong_dept_id}", headers=student_headers).status_code
        == 403
    )
    assert (
        client.get(f"/api/student/forms/{wrong_year_id}", headers=student_headers).status_code
        == 403
    )
    assert (
        client.get(f"/api/student/forms/{draft_id}", headers=student_headers).status_code
        == 404
    )

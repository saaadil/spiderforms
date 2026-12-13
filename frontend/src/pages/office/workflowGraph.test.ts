import { describe, expect, it } from "vitest"

import type {
  FormDetailResponse,
  FormFieldSchema,
  OfficeDropdownResponse,
} from "@/api/types"
import {
  autoLayoutWorkflowNodes,
  formatEdgeLabel,
  getConditionFieldOptions,
  hydrateWorkflowGraph,
  parseFiniteNumber,
  parseFiniteNumberList,
  serializeWorkflowGraph,
  validateWorkflowGraph,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from "@/pages/office/workflowGraph"

const ACTIVE_OFFICES: OfficeDropdownResponse[] = [
  { id: 10, name: "Computer Science", office_type: "DEPARTMENT" },
  { id: 20, name: "Dean Academic", office_type: "ADMIN_OFFICE" },
]

const ACTIVE_IDS = new Set([10, 20])

const FIELDS_SCHEMA: FormFieldSchema[] = [
  { id: "fee_amount", label: "Fee Amount", type: "number", required: true },
  { id: "urgent", label: "Urgent", type: "checkbox", required: true },
  {
    id: "purpose",
    label: "Purpose",
    type: "select",
    required: true,
    options: ["Passport", "Visa"],
  },
  { id: "notes", label: "Notes", type: "text", required: false },
  { id: "receipt", label: "Receipt", type: "file", required: true },
]

function makeBaseNodes(): WorkflowFlowNode[] {
  return [
    {
      id: "node_start",
      type: "START",
      position: { x: 80, y: 180 },
      deletable: false,
      data: {
        nodeType: "START",
        officeId: null,
        officeName: null,
        officeType: null,
      },
    },
    {
      id: "node_dept",
      type: "OFFICE",
      position: { x: 340, y: 180 },
      deletable: true,
      data: {
        nodeType: "OFFICE",
        officeId: 10,
        officeName: "Computer Science",
        officeType: "DEPARTMENT",
      },
    },
    {
      id: "node_dean",
      type: "OFFICE",
      position: { x: 600, y: 80 },
      deletable: true,
      data: {
        nodeType: "OFFICE",
        officeId: 20,
        officeName: "Dean Academic",
        officeType: "ADMIN_OFFICE",
      },
    },
    {
      id: "node_end",
      type: "END",
      position: { x: 900, y: 180 },
      deletable: false,
      data: {
        nodeType: "END",
        officeId: null,
        officeName: null,
        officeType: null,
      },
    },
  ]
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  priority = 0,
  condition: WorkflowFlowEdge["data"] extends { condition: infer C } | undefined
    ? C
    : never = null
): WorkflowFlowEdge {
  return {
    id,
    source,
    target,
    data: { priority, condition },
  }
}

describe("workflowGraph", () => {
  it("parses finite numbers strictly without empty-string coercion", () => {
    expect(parseFiniteNumber("")).toBeNull()
    expect(parseFiniteNumber("   ")).toBeNull()
    expect(parseFiniteNumber("NaN")).toBeNull()
    expect(parseFiniteNumber("Infinity")).toBeNull()
    expect(parseFiniteNumber("abc")).toBeNull()
    expect(parseFiniteNumber("0")).toBe(0)
    expect(parseFiniteNumber(" -42.5 ")).toBe(-42.5)

    expect(parseFiniteNumberList("")).toBeNull()
    expect(parseFiniteNumberList("10, ")).toBeNull()
    expect(parseFiniteNumberList("10, abc")).toBeNull()
    expect(parseFiniteNumberList("10, 20.5, 30")).toEqual([10, 20.5, 30])
  })

  it("hydrates starter canvas when empty and excludes file fields from condition options", () => {
    const emptyForm: FormDetailResponse = {
      id: 1,
      title: "Test",
      description: null,
      issued_by_office_id: 20,
      issued_by_office_name: "Dean Academic",
      fields_schema: FIELDS_SCHEMA,
      target_departments: null,
      target_years: null,
      is_published: false,
      is_closed: false,
      created_at: "2026-01-01T00:00:00Z",
      nodes: [],
      edges: [],
    }

    const hydrated = hydrateWorkflowGraph(emptyForm, ACTIVE_OFFICES)
    expect(hydrated.nodes).toHaveLength(2)
    expect(hydrated.nodes[0]!.position).toEqual({ x: 80, y: 180 })
    expect(hydrated.nodes[1]!.position).toEqual({ x: 680, y: 180 })
    expect(hydrated.nodes[0]!.deletable).toBe(false)
    expect(hydrated.nodes[1]!.deletable).toBe(false)
    expect(hydrated.edges).toEqual([])

    const fieldOpts = getConditionFieldOptions(FIELDS_SCHEMA)
    expect(fieldOpts.map((o) => o.id)).toEqual([
      "student.academic_year",
      "student.department_id",
      "fee_amount",
      "urgent",
      "purpose",
      "notes",
    ])
    expect(fieldOpts.some((o) => o.id === "receipt")).toBe(false)
  })

  it("accepts a valid branching conditional DAG, serializes strictly, and auto-layouts without overlaps", () => {
    const nodes = makeBaseNodes().map((n) => ({
      ...n,
      position: { x: 100.4, y: 100.6 },
    }))
    const edges = [
      makeEdge("e1", "node_start", "node_dept"),
      makeEdge("e2", "node_dept", "node_dean", 0, {
        field: "fee_amount",
        op: ">",
        value: 5000,
        rawValue: "5000",
      }),
      makeEdge("e3", "node_dept", "node_end"),
      makeEdge("e4", "node_dean", "node_end"),
    ]

    const issues = validateWorkflowGraph(
      nodes,
      edges,
      FIELDS_SCHEMA,
      ACTIVE_IDS
    )
    expect(issues).toEqual([])

    const payload = serializeWorkflowGraph(nodes, edges)
    expect(payload).toEqual({
      nodes: [
        {
          client_id: "node_start",
          node_type: "START",
          office_id: null,
          pos_x: 100,
          pos_y: 101,
        },
        {
          client_id: "node_dept",
          node_type: "OFFICE",
          office_id: 10,
          pos_x: 100,
          pos_y: 101,
        },
        {
          client_id: "node_dean",
          node_type: "OFFICE",
          office_id: 20,
          pos_x: 100,
          pos_y: 101,
        },
        {
          client_id: "node_end",
          node_type: "END",
          office_id: null,
          pos_x: 100,
          pos_y: 101,
        },
      ],
      edges: [
        {
          source_client_id: "node_start",
          target_client_id: "node_dept",
          priority: 0,
          condition: null,
        },
        {
          source_client_id: "node_dept",
          target_client_id: "node_dean",
          priority: 0,
          condition: { field: "fee_amount", op: ">", value: 5000 },
        },
        {
          source_client_id: "node_dept",
          target_client_id: "node_end",
          priority: 0,
          condition: null,
        },
        {
          source_client_id: "node_dean",
          target_client_id: "node_end",
          priority: 0,
          condition: null,
        },
      ],
    })

    const laidOut = autoLayoutWorkflowNodes(nodes, edges)
    const coordKeys = new Set(
      laidOut.map((n) => `${n.position.x}:${n.position.y}`)
    )
    expect(coordKeys.size).toBe(4)
    const startX = laidOut.find((n) => n.id === "node_start")!.position.x
    const deptX = laidOut.find((n) => n.id === "node_dept")!.position.x
    const deanX = laidOut.find((n) => n.id === "node_dean")!.position.x
    const endX = laidOut.find((n) => n.id === "node_end")!.position.x
    expect(startX).toBeLessThan(deptX)
    expect(deptX).toBeLessThan(deanX)
    expect(deanX).toBeLessThan(endX)
  })

  it("rejects DAG topology and condition invariant violations", () => {
    const [start, dept, dean, end] = makeBaseNodes()

    // Missing OFFICE node
    expect(
      validateWorkflowGraph(
        [start!, end!],
        [makeEdge("e1", "node_start", "node_end")],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("at least 1 Office"))
    ).toBe(true)

    // Cycle A -> B -> A
    expect(
      validateWorkflowGraph(
        [start!, dept!, dean!, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_dean"),
          makeEdge("e3", "node_dean", "node_dept"),
          makeEdge("e4", "node_dean", "node_end", 0, {
            field: "urgent",
            op: "==",
            value: true,
          }),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("cycle"))
    ).toBe(true)

    // Unreachable & dead-end nodes
    const topoIssues = validateWorkflowGraph(
      [start!, dept!, dean!, end!],
      [
        makeEdge("e1", "node_start", "node_dept"),
        makeEdge("e2", "node_dept", "node_end"),
      ],
      FIELDS_SCHEMA,
      ACTIVE_IDS
    )
    expect(topoIssues.some((i) => i.message.includes("unreachable"))).toBe(true)
    expect(topoIssues.some((i) => i.message.includes("path to END"))).toBe(true)

    // Missing fallback and duplicate fallback edges
    expect(
      validateWorkflowGraph(
        [start!, dept!, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_end", 0, {
            field: "urgent",
            op: "==",
            value: true,
          }),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("exactly 1 unconditional fallback"))
    ).toBe(true)

    expect(
      validateWorkflowGraph(
        [start!, dept!, dean!, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_dean"),
          makeEdge("e3", "node_dept", "node_end"),
          makeEdge("e4", "node_dean", "node_end"),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("found 2"))
    ).toBe(true)

    // Duplicate conditional priority
    expect(
      validateWorkflowGraph(
        [start!, dept!, dean!, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_dean", 1, {
            field: "urgent",
            op: "==",
            value: true,
          }),
          makeEdge("e3", "node_dept", "node_end", 1, {
            field: "fee_amount",
            op: ">",
            value: 100,
          }),
          makeEdge("e4", "node_dept", "node_end"),
          makeEdge("e5", "node_dean", "node_end"),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("Duplicate priority 1"))
    ).toBe(true)

    // Inactive office ID
    const inactiveOfficeNode: WorkflowFlowNode = {
      ...dept!,
      data: { ...dept!.data, officeId: 999 },
    }
    expect(
      validateWorkflowGraph(
        [start!, inactiveOfficeNode, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_end"),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("inactive office (#999)"))
    ).toBe(true)

    // Condition invariant failures (unknown, file, numeric op on text, blank numeric value, non-bool checkbox, invalid select option)
    const badConditions: Array<
      NonNullable<NonNullable<WorkflowFlowEdge["data"]>["condition"]>
    > = [
      { field: "does_not_exist", op: "==", value: "x" },
      { field: "receipt", op: "==", value: "x" },
      { field: "notes", op: ">", value: 10 },
      { field: "fee_amount", op: ">", value: "" },
      { field: "urgent", op: "==", value: "yes" },
      { field: "purpose", op: "==", value: "DeletedOption" },
    ]
    for (const cond of badConditions) {
      const issues = validateWorkflowGraph(
        [start!, dept!, end!],
        [
          makeEdge("e1", "node_start", "node_dept"),
          makeEdge("e2", "node_dept", "node_end", 0, cond),
          makeEdge("e3", "node_dept", "node_end"),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      )
      expect(issues.length).toBeGreaterThan(0)
    }
  })

  it("hydrates, validates, auto-layouts, and serializes STUDENT_DEPARTMENT nodes and compound conditions", () => {
    const detail: FormDetailResponse = {
      id: 2,
      title: "Hostel Vacation Form",
      description: null,
      issued_by_office_id: 20,
      issued_by_office_name: "Dean Academic",
      fields_schema: FIELDS_SCHEMA,
      target_departments: null,
      target_years: null,
      is_published: false,
      is_closed: false,
      created_at: "2026-02-01T00:00:00Z",
      nodes: [
        {
          id: 1,
          office_id: null,
          office_name: null,
          node_type: "START",
          pos_x: 80,
          pos_y: 180,
        },
        {
          id: 2,
          office_id: null,
          office_name: null,
          node_type: "STUDENT_DEPARTMENT",
          pos_x: 340,
          pos_y: 100,
        },
        {
          id: 3,
          office_id: 20,
          office_name: "Dean Academic",
          node_type: "OFFICE",
          pos_x: 620,
          pos_y: 180,
        },
        {
          id: 4,
          office_id: null,
          office_name: null,
          node_type: "END",
          pos_x: 900,
          pos_y: 180,
        },
      ],
      edges: [
        {
          id: 10,
          source_node_id: 1,
          target_node_id: 2,
          priority: 1,
          condition: {
            logic: "AND",
            rules: [
              { field: "student.academic_year", op: "==", value: 1 },
              { field: "urgent", op: "==", value: true },
            ],
          },
        },
        {
          id: 11,
          source_node_id: 1,
          target_node_id: 3,
          priority: 0,
          condition: null,
        },
        {
          id: 12,
          source_node_id: 2,
          target_node_id: 3,
          priority: 0,
          condition: null,
        },
        {
          id: 13,
          source_node_id: 3,
          target_node_id: 4,
          priority: 0,
          condition: null,
        },
      ],
    }

    const { nodes, edges } = hydrateWorkflowGraph(detail, ACTIVE_OFFICES)
    const dynNode = nodes.find((n) => n.data.nodeType === "STUDENT_DEPARTMENT")
    expect(dynNode?.deletable).toBe(true)
    expect(dynNode?.data.officeId).toBeNull()

    expect(
      validateWorkflowGraph(nodes, edges, FIELDS_SCHEMA, ACTIVE_IDS)
    ).toEqual([])

    const payload = serializeWorkflowGraph(nodes, edges)
    expect(
      payload.nodes.find((n) => n.node_type === "STUDENT_DEPARTMENT")
        ?.office_id
    ).toBeNull()
    expect(payload.edges[0].condition).toEqual({
      logic: "AND",
      rules: [
        { field: "student.academic_year", op: "==", value: 1 },
        { field: "urgent", op: "==", value: true },
      ],
    })

    expect(
      formatEdgeLabel(1, edges[0].data?.condition ?? null)
    ).toBe("P1: student.academic_year == 1 AND urgent == true")

    const laidOut = autoLayoutWorkflowNodes(nodes, edges)
    expect(laidOut.every((n) => Number.isFinite(n.position.x))).toBe(true)

    // Workflow with ONLY START -> STUDENT_DEPARTMENT -> END is valid
    const startOnly = nodes.find((n) => n.data.nodeType === "START")!
    const endOnly = nodes.find((n) => n.data.nodeType === "END")!
    expect(
      validateWorkflowGraph(
        [startOnly, dynNode!, endOnly],
        [
          makeEdge("se1", startOnly.id, dynNode!.id),
          makeEdge("se2", dynNode!.id, endOnly.id),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      )
    ).toEqual([])

    // STUDENT_DEPARTMENT with non-null officeId or missing fallback fails validation
    const badDynNode: WorkflowFlowNode = {
      ...dynNode!,
      data: { ...dynNode!.data, officeId: 10 },
    }
    expect(
      validateWorkflowGraph(
        [startOnly, badDynNode, endOnly],
        [
          makeEdge("se1", startOnly.id, badDynNode.id),
          makeEdge("se2", badDynNode.id, endOnly.id),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("cannot specify a fixed office"))
    ).toBe(true)
  })

  it("validates compound AND/OR rules, unwraps single-rule compounds on save, and rejects invalid nested rules", () => {
    const [start, dept, , end] = makeBaseNodes()

    // Single-rule wrapped in compound collapses cleanly to a flat leaf rule on serialize
    const wrappedSingleEdge = makeEdge("e1", start.id, dept.id, 1, {
      logic: "OR",
      rules: [{ field: "fee_amount", op: ">", value: 250, rawValue: "250" }],
    })
    const serialized = serializeWorkflowGraph(
      [start, dept, end],
      [
        wrappedSingleEdge,
        makeEdge("e2", start.id, end.id),
        makeEdge("e3", dept.id, end.id),
      ]
    )
    expect(serialized.edges[0].condition).toEqual({
      field: "fee_amount",
      op: ">",
      value: 250,
    })

    // Valid OR compound rule passes validation
    expect(
      validateWorkflowGraph(
        [start, dept, end],
        [
          makeEdge("e1", start.id, dept.id, 1, {
            logic: "OR",
            rules: [
              { field: "fee_amount", op: ">", value: 1000 },
              { field: "student.academic_year", op: "in", value: [1, 2] },
            ],
          }),
          makeEdge("e2", start.id, end.id),
          makeEdge("e3", dept.id, end.id),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      )
    ).toEqual([])

    // Invalid second nested rule is caught
    expect(
      validateWorkflowGraph(
        [start, dept, end],
        [
          makeEdge("e1", start.id, dept.id, 1, {
            logic: "AND",
            rules: [
              { field: "urgent", op: "==", value: true },
              { field: "notes", op: ">", value: 10 },
            ],
          }),
          makeEdge("e2", start.id, end.id),
          makeEdge("e3", dept.id, end.id),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) =>
        i.message.includes('Operator ">" is not supported for text field "notes"')
      )
    ).toBe(true)

    // Empty rules array is rejected
    expect(
      validateWorkflowGraph(
        [start, dept, end],
        [
          makeEdge("e1", start.id, dept.id, 1, {
            logic: "AND",
            rules: [],
          }),
          makeEdge("e2", start.id, end.id),
          makeEdge("e3", dept.id, end.id),
        ],
        FIELDS_SCHEMA,
        ACTIVE_IDS
      ).some((i) => i.message.includes("between 1 and 10 rules"))
    ).toBe(true)
  })
})

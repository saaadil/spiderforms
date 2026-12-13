import type { Edge, Node } from "@xyflow/react"

import type {
  FormDetailResponse,
  FormFieldSchema,
  FormFieldType,
  OfficeDropdownResponse,
  WorkflowConditionOp,
  WorkflowConditionSchema,
  WorkflowEdgeInput,
  WorkflowNodeInput,
  WorkflowNodeType,
  WorkflowSaveRequest,
} from "@/api/types"

export type WorkflowNodeData = {
  nodeType: WorkflowNodeType
  officeId: number | null
  officeName: string | null
  officeType: string | null
  hasInactiveOffice?: boolean
  hasError?: boolean
}

export type WorkflowFlowNode = Node<WorkflowNodeData, WorkflowNodeType>

export type WorkflowConditionValue =
  | WorkflowConditionSchema["value"]
  | null

export type WorkflowConditionDraft = {
  field: string
  op: WorkflowConditionOp
  value: WorkflowConditionSchema["value"]
  rawValue?: string
}

export type CompoundConditionLogic = "AND" | "OR"

export type WorkflowCompoundConditionDraft = {
  logic: CompoundConditionLogic
  rules: WorkflowConditionDraft[]
}

export type WorkflowEdgeConditionDraft =
  | WorkflowConditionDraft
  | WorkflowCompoundConditionDraft

export type WorkflowEdgeData = {
  priority: number
  condition: WorkflowEdgeConditionDraft | null
  hasError?: boolean
}

export type WorkflowFlowEdge = Edge<WorkflowEdgeData>

export function isCompoundConditionDraft(
  condition: WorkflowEdgeConditionDraft
): condition is WorkflowCompoundConditionDraft {
  return "rules" in condition
}

export function getConditionRules(
  condition: WorkflowEdgeConditionDraft | null
): { logic: CompoundConditionLogic; rules: WorkflowConditionDraft[] } {
  if (!condition) {
    return { logic: "AND", rules: [] }
  }
  if (isCompoundConditionDraft(condition)) {
    return { logic: condition.logic, rules: condition.rules }
  }
  return { logic: "AND", rules: [condition] }
}

export type ConditionValueKind =
  | "student_year"
  | "student_department"
  | "number"
  | "checkbox"
  | "select"
  | "text"
  | "date"

export type ConditionFieldOption = {
  id: string
  label: string
  source: "context" | "form"
  fieldType: FormFieldType
  valueKind: ConditionValueKind
  allowedOps: readonly WorkflowConditionOp[]
  options?: readonly string[]
}

export type WorkflowValidationIssue = {
  message: string
  nodeId?: string
  edgeId?: string
}

export const EDGE_MARKER_END = { type: "arrowclosed" as const }

export const NUMERIC_OPS: readonly WorkflowConditionOp[] = [
  "==",
  "!=",
  ">",
  ">=",
  "<",
  "<=",
  "in",
  "not_in",
]

export const COLLECTION_STRING_OPS: readonly WorkflowConditionOp[] = [
  "==",
  "!=",
  "in",
  "not_in",
]

export const CHECKBOX_OPS: readonly WorkflowConditionOp[] = ["==", "!="]

const RESERVED_CONTEXT_FIELDS: readonly ConditionFieldOption[] = [
  {
    id: "student.academic_year",
    label: "Student Academic Year",
    source: "context",
    fieldType: "number",
    valueKind: "student_year",
    allowedOps: NUMERIC_OPS,
  },
  {
    id: "student.department_id",
    label: "Student Department",
    source: "context",
    fieldType: "number",
    valueKind: "student_department",
    allowedOps: NUMERIC_OPS,
  },
]

export function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === "") {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseFiniteNumberList(raw: string): number[] | null {
  const trimmed = raw.trim()
  if (trimmed === "") {
    return null
  }
  const segments = raw.split(",")
  const parsedValues: number[] = []
  for (const segment of segments) {
    const val = parseFiniteNumber(segment)
    if (val === null) {
      return null
    }
    parsedValues.push(val)
  }
  return parsedValues.length > 0 ? parsedValues : null
}

export function getAllowedOpsForField(
  fieldType: FormFieldType
): readonly WorkflowConditionOp[] {
  if (fieldType === "number") return NUMERIC_OPS
  if (fieldType === "checkbox") return CHECKBOX_OPS
  return COLLECTION_STRING_OPS
}

export function getConditionFieldOptions(
  fieldsSchema: readonly FormFieldSchema[]
): ConditionFieldOption[] {
  const formOptions: ConditionFieldOption[] = []

  for (const field of fieldsSchema) {
    if (field.type === "file") {
      continue
    }
    let valueKind: ConditionValueKind = "text"
    if (field.type === "number") valueKind = "number"
    else if (field.type === "checkbox") valueKind = "checkbox"
    else if (field.type === "select") valueKind = "select"
    else if (field.type === "date") valueKind = "date"

    formOptions.push({
      id: field.id,
      label: field.label,
      source: "form",
      fieldType: field.type,
      valueKind,
      allowedOps: getAllowedOpsForField(field.type),
      options: field.type === "select" ? (field.options ?? []) : undefined,
    })
  }

  return [...RESERVED_CONTEXT_FIELDS, ...formOptions]
}

function formatLeafRuleSummary(rule: WorkflowConditionDraft): string {
  const formattedValue = Array.isArray(rule.value)
    ? `[${rule.value.join(", ")}]`
    : String(rule.value)
  return `${rule.field} ${rule.op} ${formattedValue}`
}

export function formatEdgeLabel(
  priority: number,
  condition: WorkflowEdgeConditionDraft | null
): string {
  if (!condition) {
    return "Fallback"
  }
  if (isCompoundConditionDraft(condition)) {
    if (condition.rules.length === 0) {
      return `P${priority}: (No rules)`
    }
    return `P${priority}: ${condition.rules.map(formatLeafRuleSummary).join(` ${condition.logic} `)}`
  }
  return `P${priority}: ${formatLeafRuleSummary(condition)}`
}

function normalizeLeafCondition(
  raw: Record<string, unknown>
): WorkflowConditionDraft {
  const field = typeof raw.field === "string" ? raw.field : ""
  const op = (
    typeof raw.op === "string" ? raw.op : "=="
  ) as WorkflowConditionOp
  const value = raw.value as WorkflowConditionSchema["value"]
  const rawValue = Array.isArray(value)
    ? value.map(String).join(", ")
    : typeof value === "number" || typeof value === "string"
      ? String(value)
      : undefined

  return {
    field,
    op,
    value,
    rawValue,
  }
}

function normalizeHydratedCondition(
  raw: Record<string, unknown> | null
): WorkflowEdgeConditionDraft | null {
  if (!raw || typeof raw !== "object") {
    return null
  }
  if ("rules" in raw && Array.isArray(raw.rules)) {
    const logic: CompoundConditionLogic = raw.logic === "OR" ? "OR" : "AND"
    const normalizedRules = raw.rules
      .filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object")
      )
      .map(normalizeLeafCondition)
    if (normalizedRules.length === 0) {
      return null
    }
    return {
      logic,
      rules: normalizedRules,
    }
  }
  return normalizeLeafCondition(raw)
}

export function getNodeDisplayLabel(node: WorkflowFlowNode): string {
  if (node.data.nodeType === "START") return "START"
  if (node.data.nodeType === "END") return "END"
  if (node.data.nodeType === "STUDENT_DEPARTMENT") {
    return "Student's Department (Dynamic)"
  }
  return (
    node.data.officeName ??
    (node.data.officeId !== null
      ? `Inactive Office #${node.data.officeId}`
      : "Unassigned Office")
  )
}

export function hydrateWorkflowGraph(
  detail: FormDetailResponse,
  activeOffices: readonly OfficeDropdownResponse[] = [],
  options?: { officesLoaded?: boolean }
): { nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] } {
  const officesLoaded = options?.officesLoaded ?? true
  const activeOfficeMap = new Map<number, OfficeDropdownResponse>(
    activeOffices.map((o) => [o.id, o])
  )

  if (detail.nodes.length === 0) {
    return {
      nodes: [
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
          id: "node_end",
          type: "END",
          position: { x: 680, y: 180 },
          deletable: false,
          data: {
            nodeType: "END",
            officeId: null,
            officeName: null,
            officeType: null,
          },
        },
      ],
      edges: [],
    }
  }

  const nodes: WorkflowFlowNode[] = detail.nodes.map((node) => {
    const nodeType = node.node_type as WorkflowNodeType
    const activeOffice =
      node.office_id !== null ? activeOfficeMap.get(node.office_id) : undefined
    const hasInactiveOffice =
      nodeType === "OFFICE" &&
      (node.office_id === null || (officesLoaded && !activeOffice))

    return {
      id: `node_${node.id}`,
      type: nodeType,
      position: { x: node.pos_x, y: node.pos_y },
      deletable:
        nodeType === "OFFICE" || nodeType === "STUDENT_DEPARTMENT",
      data: {
        nodeType,
        officeId: nodeType === "OFFICE" ? node.office_id : null,
        officeName:
          nodeType === "OFFICE"
            ? (activeOffice?.name ??
              node.office_name ??
              (node.office_id !== null ? `Office #${node.office_id}` : null))
            : null,
        officeType:
          nodeType === "OFFICE" ? (activeOffice?.office_type ?? null) : null,
        hasInactiveOffice,
      },
    }
  })

  const edges: WorkflowFlowEdge[] = detail.edges.map((edge) => {
    const condition = normalizeHydratedCondition(edge.condition)
    return {
      id: `edge_${edge.id}`,
      source: `node_${edge.source_node_id}`,
      target: `node_${edge.target_node_id}`,
      type: "smoothstep",
      markerEnd: EDGE_MARKER_END,
      label: formatEdgeLabel(edge.priority, condition),
      data: {
        priority: edge.priority,
        condition,
      },
    }
  })

  return { nodes, edges }
}

function serializeLeafCondition(
  cond: WorkflowConditionDraft
): WorkflowConditionSchema {
  return {
    field: cond.field.trim(),
    op: cond.op,
    value: cond.value,
  }
}

export function serializeWorkflowGraph(
  nodes: readonly WorkflowFlowNode[],
  edges: readonly WorkflowFlowEdge[]
): WorkflowSaveRequest {
  const serializedNodes: WorkflowNodeInput[] = nodes.map((node) => {
    const nodeType = node.data.nodeType
    return {
      client_id: node.id,
      node_type: nodeType,
      office_id: nodeType === "OFFICE" ? node.data.officeId : null,
      pos_x: Number.isFinite(node.position.x) ? Math.round(node.position.x) : 0,
      pos_y: Number.isFinite(node.position.y) ? Math.round(node.position.y) : 0,
    }
  })

  const serializedEdges: WorkflowEdgeInput[] = edges.map((edge) => {
    const cond = edge.data?.condition ?? null
    const rawPriority = edge.data?.priority ?? 0

    let serializedCondition: WorkflowEdgeInput["condition"] = null
    if (cond) {
      if (isCompoundConditionDraft(cond)) {
        if (cond.rules.length === 1) {
          serializedCondition = serializeLeafCondition(cond.rules[0]!)
        } else {
          serializedCondition = {
            logic: cond.logic,
            rules: cond.rules.map(serializeLeafCondition),
          }
        }
      } else {
        serializedCondition = serializeLeafCondition(cond)
      }
    }

    return {
      source_client_id: edge.source,
      target_client_id: edge.target,
      priority: cond ? (Number.isInteger(rawPriority) ? rawPriority : 0) : 0,
      condition: serializedCondition,
    }
  })

  return {
    nodes: serializedNodes,
    edges: serializedEdges,
  }
}

function validateLeafRule(
  rule: WorkflowConditionDraft,
  edgeId: string,
  reservedMap: ReadonlyMap<string, ConditionFieldOption>,
  schemaFieldMap: ReadonlyMap<string, FormFieldSchema>,
  issues: WorkflowValidationIssue[]
): void {
  const fieldId = rule.field.trim()
  if (!fieldId) {
    issues.push({
      message: "Conditional transition must specify a field.",
      edgeId,
    })
    return
  }

  const reserved = reservedMap.get(fieldId)
  const schemaField = schemaFieldMap.get(fieldId)

  let fieldType: FormFieldType
  let selectOptions: Set<string> | null = null

  if (reserved) {
    fieldType = reserved.fieldType
  } else if (schemaField) {
    fieldType = schemaField.type
    if (schemaField.type === "select" && schemaField.options) {
      selectOptions = new Set(schemaField.options)
    }
  } else {
    issues.push({
      message: `Condition references unknown field "${fieldId}".`,
      edgeId,
    })
    return
  }

  if (fieldType === "file") {
    issues.push({
      message: `Workflow conditions cannot branch on file field "${fieldId}".`,
      edgeId,
    })
    return
  }

  const allowedOps = getAllowedOpsForField(fieldType)
  if (!allowedOps.includes(rule.op)) {
    issues.push({
      message: `Operator "${rule.op}" is not supported for ${fieldType} field "${fieldId}".`,
      edgeId,
    })
    return
  }

  const isListOp = rule.op === "in" || rule.op === "not_in"
  if (isListOp) {
    if (!Array.isArray(rule.value) || rule.value.length === 0) {
      issues.push({
        message: `Operator "${rule.op}" on "${fieldId}" requires at least 1 value.`,
        edgeId,
      })
      return
    }
    if (rule.value.length > 50) {
      issues.push({
        message: `Operator "${rule.op}" on "${fieldId}" cannot exceed 50 items.`,
        edgeId,
      })
      return
    }
  } else if (Array.isArray(rule.value)) {
    issues.push({
      message: `Operator "${rule.op}" on "${fieldId}" requires a single value.`,
      edgeId,
    })
    return
  }

  const values = Array.isArray(rule.value) ? rule.value : [rule.value]

  if (fieldType === "number") {
    const validNumbers = values.every(
      (v) => typeof v === "number" && Number.isFinite(v)
    )
    if (!validNumbers) {
      issues.push({
        message: `Condition on numeric field "${fieldId}" requires finite numeric value(s).`,
        edgeId,
      })
    }
  } else if (fieldType === "checkbox") {
    if (!values.every((v) => typeof v === "boolean")) {
      issues.push({
        message: `Condition on checkbox field "${fieldId}" requires a boolean (true/false) value.`,
        edgeId,
      })
    }
  } else if (fieldType === "select") {
    const validStrings = values.every(
      (v) => typeof v === "string" && v.length > 0 && v.length <= 200
    )
    if (!validStrings) {
      issues.push({
        message: `Condition on select field "${fieldId}" requires valid option string(s).`,
        edgeId,
      })
    } else if (
      selectOptions !== null &&
      !values.every((v) => selectOptions.has(v as string))
    ) {
      issues.push({
        message: `Condition value for select field "${fieldId}" must match defined options.`,
        edgeId,
      })
    }
  } else {
    const validText = values.every(
      (v) => typeof v === "string" && v.length <= 200
    )
    if (!validText) {
      issues.push({
        message: `Condition value on "${fieldId}" must be a string up to 200 characters.`,
        edgeId,
      })
    }
  }
}

export function validateWorkflowGraph(
  nodes: readonly WorkflowFlowNode[],
  edges: readonly WorkflowFlowEdge[],
  fieldsSchema: readonly FormFieldSchema[],
  activeOfficeIds: ReadonlySet<number> | null
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = []

  const startNodes = nodes.filter((n) => n.data.nodeType === "START")
  const endNodes = nodes.filter((n) => n.data.nodeType === "END")
  const stageNodes = nodes.filter(
    (n) =>
      n.data.nodeType === "OFFICE" || n.data.nodeType === "STUDENT_DEPARTMENT"
  )

  if (startNodes.length !== 1) {
    issues.push({
      message: `Workflow must contain exactly 1 START node (found ${startNodes.length}).`,
    })
  }
  if (endNodes.length !== 1) {
    issues.push({
      message: `Workflow must contain exactly 1 END node (found ${endNodes.length}).`,
    })
  }
  if (stageNodes.length === 0) {
    issues.push({
      message:
        "Workflow must include at least 1 Office or Student Department approval stage.",
    })
  }
  if (nodes.length < 3 || nodes.length > 50) {
    issues.push({
      message: `Workflow must contain between 3 and 50 nodes (found ${nodes.length}).`,
    })
  }
  if (edges.length < 2 || edges.length > 200) {
    issues.push({
      message: `Workflow must contain between 2 and 200 connections (found ${edges.length}).`,
    })
  }

  const nodeMap = new Map<string, WorkflowFlowNode>()
  for (const node of nodes) {
    if (nodeMap.has(node.id)) {
      issues.push({
        message: `Duplicate node identifier "${node.id}".`,
        nodeId: node.id,
      })
    }
    nodeMap.set(node.id, node)

    if (node.data.nodeType === "OFFICE") {
      if (
        node.data.officeId === null ||
        !Number.isInteger(node.data.officeId) ||
        node.data.officeId <= 0
      ) {
        issues.push({
          message: `Office stage "${node.id}" must be assigned to a valid office.`,
          nodeId: node.id,
        })
      } else if (
        activeOfficeIds !== null &&
        !activeOfficeIds.has(node.data.officeId)
      ) {
        issues.push({
          message: `Stage "${getNodeDisplayLabel(node)}" references an inactive office (#${node.data.officeId}).`,
          nodeId: node.id,
        })
      }
    } else if (node.data.officeId !== null) {
      issues.push({
        message: `${node.data.nodeType} stage "${getNodeDisplayLabel(node)}" cannot specify a fixed office.`,
        nodeId: node.id,
      })
    }
  }

  const startId = startNodes.length === 1 ? startNodes[0]!.id : null
  const endId = endNodes.length === 1 ? endNodes[0]!.id : null

  const adj = new Map<string, WorkflowFlowEdge[]>()
  const revAdj = new Map<string, string[]>()
  const inDegree = new Map<string, number>()
  for (const node of nodes) {
    adj.set(node.id, [])
    revAdj.set(node.id, [])
    inDegree.set(node.id, 0)
  }

  for (const edge of edges) {
    const srcNode = nodeMap.get(edge.source)
    const dstNode = nodeMap.get(edge.target)

    if (!srcNode || !dstNode) {
      issues.push({
        message: "Connection references a missing node.",
        edgeId: edge.id,
      })
      continue
    }

    if (edge.source === edge.target) {
      issues.push({
        message: `Self-loop connection on "${getNodeDisplayLabel(srcNode)}" is not allowed.`,
        nodeId: srcNode.id,
        edgeId: edge.id,
      })
      continue
    }

    if (startId && edge.target === startId) {
      issues.push({
        message: "START cannot have incoming connections.",
        nodeId: startId,
        edgeId: edge.id,
      })
    }

    if (endId && edge.source === endId) {
      issues.push({
        message: "END cannot have outgoing connections.",
        nodeId: endId,
        edgeId: edge.id,
      })
    }

    adj.get(edge.source)!.push(edge)
    revAdj.get(edge.target)!.push(edge.source)
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
  }

  // Kahn's algorithm for cycle detection
  const queue: string[] = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id)
  }
  let visitedCount = 0
  while (queue.length > 0) {
    const curr = queue.shift()!
    visitedCount += 1
    for (const outEdge of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(outEdge.target) ?? 0) - 1
      inDegree.set(outEdge.target, nextDeg)
      if (nextDeg === 0) {
        queue.push(outEdge.target)
      }
    }
  }
  if (visitedCount !== nodes.length) {
    issues.push({
      message: "Invalid workflow: cycle detected in approval graph.",
    })
  }

  // Forward reachability from START
  if (startId) {
    const reachableFromStart = new Set<string>([startId])
    const bfs: string[] = [startId]
    while (bfs.length > 0) {
      const curr = bfs.shift()!
      for (const outEdge of adj.get(curr) ?? []) {
        if (!reachableFromStart.has(outEdge.target)) {
          reachableFromStart.add(outEdge.target)
          bfs.push(outEdge.target)
        }
      }
    }
    for (const node of nodes) {
      if (!reachableFromStart.has(node.id)) {
        issues.push({
          message: `Stage "${getNodeDisplayLabel(node)}" is unreachable from START.`,
          nodeId: node.id,
        })
      }
    }
  }

  // Reverse reachability from END
  if (endId) {
    const canReachEnd = new Set<string>([endId])
    const revBfs: string[] = [endId]
    while (revBfs.length > 0) {
      const curr = revBfs.shift()!
      for (const prevId of revAdj.get(curr) ?? []) {
        if (!canReachEnd.has(prevId)) {
          canReachEnd.add(prevId)
          revBfs.push(prevId)
        }
      }
    }
    for (const node of nodes) {
      if (!canReachEnd.has(node.id)) {
        issues.push({
          message: `Stage "${getNodeDisplayLabel(node)}" has no valid path to END.`,
          nodeId: node.id,
        })
      }
    }
  }

  // Fallback & conditional priority validation per outgoing source node
  for (const node of nodes) {
    if (node.data.nodeType === "END") continue
    const outgoing = adj.get(node.id) ?? []
    const fallbackCount = outgoing.filter(
      (e) => (e.data?.condition ?? null) === null
    ).length
    if (fallbackCount !== 1) {
      issues.push({
        message: `"${getNodeDisplayLabel(node)}" must have exactly 1 unconditional fallback connection (found ${fallbackCount}).`,
        nodeId: node.id,
      })
    }

    const seenPriorities = new Set<number>()
    for (const outEdge of outgoing) {
      const cond = outEdge.data?.condition ?? null
      if (!cond) continue
      const prio = outEdge.data?.priority ?? 0
      if (!Number.isInteger(prio) || prio < 0 || prio > 1000) {
        issues.push({
          message: `Conditional connection on "${getNodeDisplayLabel(node)}" must have an integer priority between 0 and 1000.`,
          nodeId: node.id,
          edgeId: outEdge.id,
        })
        continue
      }
      if (seenPriorities.has(prio)) {
        issues.push({
          message: `Duplicate priority ${prio} on conditional connections from "${getNodeDisplayLabel(node)}".`,
          nodeId: node.id,
          edgeId: outEdge.id,
        })
      }
      seenPriorities.add(prio)
    }
  }

  // Schema & type checks for edge conditions (single & compound)
  const schemaFieldMap = new Map<string, FormFieldSchema>(
    fieldsSchema.map((f) => [f.id, f])
  )
  const reservedMap = new Map<string, ConditionFieldOption>(
    RESERVED_CONTEXT_FIELDS.map((f) => [f.id, f])
  )

  for (const edge of edges) {
    const cond = edge.data?.condition ?? null
    if (!cond) continue

    if (isCompoundConditionDraft(cond)) {
      if (cond.logic !== "AND" && cond.logic !== "OR") {
        issues.push({
          message: "Compound condition must use AND or OR logic.",
          edgeId: edge.id,
        })
        continue
      }
      if (cond.rules.length < 1 || cond.rules.length > 10) {
        issues.push({
          message: "Compound condition must define between 1 and 10 rules.",
          edgeId: edge.id,
        })
        continue
      }
      for (const rule of cond.rules) {
        validateLeafRule(rule, edge.id, reservedMap, schemaFieldMap, issues)
      }
    } else {
      validateLeafRule(cond, edge.id, reservedMap, schemaFieldMap, issues)
    }
  }

  return issues
}

function isStageNodeType(nodeType: WorkflowNodeType): boolean {
  return nodeType === "OFFICE" || nodeType === "STUDENT_DEPARTMENT"
}

export function autoLayoutWorkflowNodes(
  nodes: readonly WorkflowFlowNode[],
  edges: readonly WorkflowFlowEdge[]
): WorkflowFlowNode[] {
  if (nodes.length === 0) return []

  const nodeIds = new Set(nodes.map((n) => n.id))
  const adj = new Map<string, string[]>()
  const inDegree = new Map<string, number>()

  for (const node of nodes) {
    adj.set(node.id, [])
    inDegree.set(node.id, 0)
  }

  for (const edge of edges) {
    if (
      !nodeIds.has(edge.source) ||
      !nodeIds.has(edge.target) ||
      edge.source === edge.target
    ) {
      continue
    }
    adj.get(edge.source)!.push(edge.target)
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
  }

  const layerMap = new Map<string, number>()
  const startNode = nodes.find((n) => n.data.nodeType === "START")
  const endNode = nodes.find((n) => n.data.nodeType === "END")

  const queue: string[] = []
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id)
      layerMap.set(node.id, node.data.nodeType === "START" ? 0 : 1)
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!
    const currLayer = layerMap.get(curr) ?? 0
    for (const next of adj.get(curr) ?? []) {
      const candidate = currLayer + 1
      if ((layerMap.get(next) ?? 0) < candidate) {
        layerMap.set(next, candidate)
      }
      const nextDeg = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, nextDeg)
      if (nextDeg === 0) {
        queue.push(next)
      }
    }
  }

  // Fallback layers for disconnected or cyclic nodes
  for (const node of nodes) {
    if (!layerMap.has(node.id)) {
      if (node.data.nodeType === "START") layerMap.set(node.id, 0)
      else if (isStageNodeType(node.data.nodeType)) layerMap.set(node.id, 1)
    } else if (
      isStageNodeType(node.data.nodeType) &&
      layerMap.get(node.id) === 0
    ) {
      layerMap.set(node.id, 1)
    }
  }

  let maxMiddleLayer = 1
  for (const node of nodes) {
    if (endNode && node.id === endNode.id) continue
    const l = layerMap.get(node.id) ?? 1
    if (l > maxMiddleLayer) maxMiddleLayer = l
  }

  if (startNode) {
    layerMap.set(startNode.id, 0)
  }
  if (endNode) {
    layerMap.set(endNode.id, Math.max(2, maxMiddleLayer + 1))
  }

  const columns = new Map<number, WorkflowFlowNode[]>()
  for (const node of nodes) {
    const layer = layerMap.get(node.id) ?? 1
    const col = columns.get(layer) ?? []
    col.push(node)
    columns.set(layer, col)
  }

  const posMap = new Map<string, { x: number; y: number }>()
  for (const [layer, colNodes] of columns.entries()) {
    const sortedCol = [...colNodes].sort((a, b) => {
      const yDiff = a.position.y - b.position.y
      return yDiff !== 0 ? yDiff : a.id.localeCompare(b.id)
    })
    const x = 80 + layer * 300
    sortedCol.forEach((node, idx) => {
      const y = Math.round(
        Math.max(40, 220 + (idx - (sortedCol.length - 1) / 2) * 140)
      )
      posMap.set(node.id, { x, y })
    })
  }

  return nodes.map((node) => {
    const pos = posMap.get(node.id)
    if (!pos) return node
    return {
      ...node,
      position: pos,
    }
  })
}

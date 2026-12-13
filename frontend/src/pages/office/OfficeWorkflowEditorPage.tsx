import "@xyflow/react/dist/style.css"

import { useCallback, useMemo, useRef, useState } from "react"
import {
  Background,
  Controls,
  EdgeChangeset,
  MiniMap,
  NodeChangeset,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useReactFlow,
  type Connection,
  type IsValidConnection,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  GitBranch,
  GraduationCap,
  LayoutGrid,
  Loader2,
  Lock,
  Plus,
  Rocket,
  Save,
  Trash2,
} from "lucide-react"
import { Link, useNavigate, useParams } from "react-router"
import { toast } from "sonner"

import {
  getFormDetail,
  listWorkflowOffices,
  publishForm,
  saveFormWorkflow,
  updateFormStatus,
} from "@/api/forms"
import type {
  FormDetailResponse,
  FormFieldSchema,
  OfficeDropdownResponse,
  WorkflowConditionOp,
  WorkflowConditionSchema,
} from "@/api/types"
import { FormLifecycleBadge } from "@/components/shared/StatusBadge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "cn"
import { getErrorMessage } from "@/lib/format"
import { workflowNodeTypes } from "@/pages/office/WorkflowNodes"
import {
  ACADEMIC_YEARS_OPTIONS,
  defaultConditionForField,
  parsePositiveInt,
} from "@/pages/office/workflowEditorHelpers"
import {
  EDGE_MARKER_END,
  autoLayoutWorkflowNodes,
  formatEdgeLabel,
  getConditionFieldOptions,
  getConditionRules,
  getNodeDisplayLabel,
  hydrateWorkflowGraph,
  parseFiniteNumber,
  parseFiniteNumberList,
  serializeWorkflowGraph,
  validateWorkflowGraph,
  type CompoundConditionLogic,
  type ConditionFieldOption,
  type WorkflowConditionDraft,
  type WorkflowEdgeConditionDraft,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from "@/pages/office/workflowGraph"

interface WorkflowCanvasProps {
  detail: FormDetailResponse
  activeOffices: OfficeDropdownResponse[]
  officesLoaded: boolean
}

function WorkflowEditorInner({
  detail,
  activeOffices,
  officesLoaded,
}: WorkflowCanvasProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { fitView } = useReactFlow()

  const idCounterRef = useRef(0)

  const [initialGraph] = useState(() =>
    hydrateWorkflowGraph(detail, activeOffices, { officesLoaded })
  )
  const [nodes, setNodes] = useState<WorkflowFlowNode[]>(initialGraph.nodes)
  const [edges, setEdges] = useState<WorkflowFlowEdge[]>(initialGraph.edges)
  const [isDirty, setIsDirty] = useState(false)

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)

  const [officeToAdd, setOfficeToAdd] = useState<string>("")
  const [connectSource, setConnectSource] = useState<string>("")
  const [connectTarget, setConnectTarget] = useState<string>("")

  const [saveError, setSaveError] = useState<string | null>(null)
  const [publishDialogOpen, setPublishDialogOpen] = useState(false)
  const [publishError, setPublishError] = useState<string | null>(null)
  const [closeDialogOpen, setCloseDialogOpen] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)

  const isReadOnly = detail.is_published

  const activeOfficeMap = useMemo(
    () => new Map<number, OfficeDropdownResponse>(activeOffices.map((o) => [o.id, o])),
    [activeOffices]
  )
  const activeOfficeIds = useMemo(
    () => (officesLoaded ? new Set(activeOffices.map((o) => o.id)) : null),
    [activeOffices, officesLoaded]
  )
  const activeDepartments = useMemo(
    () => activeOffices.filter((o) => o.office_type === "DEPARTMENT"),
    [activeOffices]
  )

  const defaultOfficeId =
    officeToAdd ||
    (activeOffices.length > 0 ? String(activeOffices[0]!.id) : "")

  const validationIssues = useMemo(
    () =>
      validateWorkflowGraph(
        nodes,
        edges,
        detail.fields_schema,
        activeOfficeIds
      ),
    [nodes, edges, detail.fields_schema, activeOfficeIds]
  )

  const errorNodeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const issue of validationIssues) {
      if (issue.nodeId) ids.add(issue.nodeId)
    }
    return ids
  }, [validationIssues])

  const errorEdgeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const issue of validationIssues) {
      if (issue.edgeId) ids.add(issue.edgeId)
    }
    return ids
  }, [validationIssues])

  const displayNodes = useMemo(
    () =>
      nodes.map((node) => {
        const hasError = errorNodeIds.has(node.id)
        const matchedOffice =
          node.data.nodeType === "OFFICE" && node.data.officeId !== null
            ? activeOfficeMap.get(node.data.officeId)
            : undefined
        const hasInactiveOffice =
          node.data.nodeType === "OFFICE" &&
          officesLoaded &&
          (node.data.officeId === null || !matchedOffice)
        const officeName =
          node.data.nodeType === "OFFICE"
            ? (matchedOffice?.name ?? node.data.officeName)
            : node.data.officeName
        const officeType =
          node.data.nodeType === "OFFICE"
            ? (matchedOffice?.office_type ?? node.data.officeType)
            : node.data.officeType
        if (
          Boolean(node.data.hasError) === hasError &&
          Boolean(node.data.hasInactiveOffice) === hasInactiveOffice &&
          node.data.officeName === officeName &&
          node.data.officeType === officeType
        ) {
          return node
        }
        return {
          ...node,
          data: {
            ...node.data,
            officeName,
            officeType,
            hasError,
            hasInactiveOffice,
          },
        }
      }),
    [nodes, errorNodeIds, officesLoaded, activeOfficeMap]
  )

  const displayEdges = useMemo<WorkflowFlowEdge[]>(
    () =>
      edges.map((edge) => {
        const hasError = errorEdgeIds.has(edge.id)
        const priority = edge.data?.priority ?? 0
        const condition = edge.data?.condition ?? null
        return {
          ...edge,
          label: formatEdgeLabel(priority, condition),
          style: hasError
            ? { stroke: "#dc2626", strokeWidth: 2 }
            : condition
              ? { stroke: "#0284c7", strokeWidth: 1.75 }
              : { strokeWidth: 1.75 },
          data: {
            priority,
            condition,
            hasError,
          },
        }
      }),
    [edges, errorEdgeIds]
  )

  const nodeMap = useMemo(
    () => new Map<string, WorkflowFlowNode>(displayNodes.map((n) => [n.id, n])),
    [displayNodes]
  )

  const conditionFieldOptions = useMemo(
    () => getConditionFieldOptions(detail.fields_schema),
    [detail.fields_schema]
  )

  const conditionFieldMap = useMemo(
    () =>
      new Map<string, ConditionFieldOption>(
        conditionFieldOptions.map((opt) => [opt.id, opt])
      ),
    [conditionFieldOptions]
  )

  const selectedNode = selectedNodeId ? nodeMap.get(selectedNodeId) ?? null : null
  const selectedEdge =
    selectedEdgeId
      ? displayEdges.find((e) => e.id === selectedEdgeId) ?? null
      : null

  const nonDeletableNodeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const node of nodes) {
      if (node.data.nodeType === "START" || node.data.nodeType === "END") {
        ids.add(node.id)
      }
    }
    return ids
  }, [nodes])

  const isValidConnection = useCallback<IsValidConnection<WorkflowFlowEdge>>(
    (conn) => {
      if (isReadOnly) return false
      if (!conn.source || !conn.target) return false
      if (conn.source === conn.target) return false
      const src = nodes.find((n) => n.id === conn.source)
      const dst = nodes.find((n) => n.id === conn.target)
      if (!src || !dst) return false
      if (dst.data.nodeType === "START") return false
      if (src.data.nodeType === "END") return false
      return true
    },
    [isReadOnly, nodes]
  )

  const onNodesChange = useCallback<OnNodesChange<WorkflowFlowNode>>(
    (changeset) => {
      const filtered = changeset.toArray().filter((change) => {
        if (change.type === "remove") {
          if (isReadOnly) return false
          return !nonDeletableNodeIds.has(change.id)
        }
        return true
      })

      if (filtered.length === 0) return

      const filteredChangeset = new NodeChangeset(filtered)
      const removedIds = new Set(
        filtered.filter((c) => c.type === "remove").map((c) => c.id)
      )

      setNodes((prev) => filteredChangeset.applyTo(prev))

      if (removedIds.size > 0) {
        setEdges((prev) =>
          prev.filter(
            (e) => !removedIds.has(e.source) && !removedIds.has(e.target)
          )
        )
        setSelectedNodeId((curr) =>
          curr && removedIds.has(curr) ? null : curr
        )
        setIsDirty(true)
      }
    },
    [isReadOnly, nonDeletableNodeIds]
  )

  const onEdgesChange = useCallback<OnEdgesChange<WorkflowFlowEdge>>(
    (changeset) => {
      const list = changeset.toArray()
      const filtered = isReadOnly
        ? list.filter((c) => c.type !== "remove")
        : list

      if (filtered.length === 0) return

      const filteredChangeset = new EdgeChangeset(filtered)
      const removedIds = new Set(
        filtered.filter((c) => c.type === "remove").map((c) => c.id)
      )

      setEdges((prev) => filteredChangeset.applyTo(prev))

      if (removedIds.size > 0) {
        setSelectedEdgeId((curr) =>
          curr && removedIds.has(curr) ? null : curr
        )
        setIsDirty(true)
      }
    },
    [isReadOnly]
  )

  const createNewEdgeObject = useCallback(
    (source: string, target: string): WorkflowFlowEdge => {
      idCounterRef.current += 1
      return {
        id: `edge_new_${idCounterRef.current}`,
        source,
        target,
        type: "smoothstep",
        markerEnd: EDGE_MARKER_END,
        label: "Fallback",
        data: {
          priority: 0,
          condition: null,
        },
      }
    },
    []
  )

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return
      if (!isValidConnection(connection)) return
      const newEdge = createNewEdgeObject(connection.source, connection.target)
      setEdges((prev) => addEdge(newEdge, prev))
      setSelectedNodeId(null)
      setSelectedEdgeId(newEdge.id)
      setIsDirty(true)
    },
    [createNewEdgeObject, isValidConnection]
  )

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = serializeWorkflowGraph(nodes, edges)
      return saveFormWorkflow(detail.id, payload)
    },
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      const hydrated = hydrateWorkflowGraph(updated, activeOffices, {
        officesLoaded,
      })
      setNodes(hydrated.nodes)
      setEdges(hydrated.edges)
      setIsDirty(false)
      setSelectedNodeId(null)
      setSelectedEdgeId(null)
      setSaveError(null)
      toast.success("Workflow saved.")
    },
    onError: (err: unknown) => {
      setSaveError(getErrorMessage(err, "Failed to save workflow."))
    },
  })

  const publishMutation = useMutation({
    mutationFn: () => publishForm(detail.id),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      setPublishError(null)
      setPublishDialogOpen(false)
      toast.success(`"${updated.title}" has been published.`)
    },
    onError: (err: unknown) => {
      setPublishError(getErrorMessage(err, "Failed to publish form."))
    },
  })

  const statusMutation = useMutation({
    mutationFn: (isClosed: boolean) =>
      updateFormStatus(detail.id, { is_closed: isClosed }),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["forms", updated.id], updated)
      await queryClient.invalidateQueries({ queryKey: ["office", "forms"] })
      setStatusError(null)
      setCloseDialogOpen(false)
      toast.success(
        `"${updated.title}" is now ${updated.is_closed ? "closed" : "open for submissions"}.`
      )
    },
    onError: (err: unknown) => {
      const message = getErrorMessage(err, "Failed to update form status.")
      setStatusError(message)
      toast.error(message)
    },
  })

  function handleAddOfficeStage() {
    if (isReadOnly || !defaultOfficeId) return
    const officeId = Number(defaultOfficeId)
    const office = activeOfficeMap.get(officeId)
    if (!office) return

    idCounterRef.current += 1
    const officeNodeCount = nodes.filter(
      (n) => n.data.nodeType === "OFFICE"
    ).length
    const newNode: WorkflowFlowNode = {
      id: `stage_new_${idCounterRef.current}`,
      type: "OFFICE",
      position: {
        x: 340 + (officeNodeCount % 3) * 60,
        y: 120 + (officeNodeCount % 4) * 120,
      },
      deletable: true,
      data: {
        nodeType: "OFFICE",
        officeId: office.id,
        officeName: office.name,
        officeType: office.office_type,
        hasInactiveOffice: false,
      },
    }

    setNodes((prev) => [...prev, newNode])
    setSelectedEdgeId(null)
    setSelectedNodeId(newNode.id)
    setIsDirty(true)
  }

  function handleAddStudentDepartmentStage() {
    if (isReadOnly) return

    idCounterRef.current += 1
    const stageNodeCount = nodes.filter(
      (n) =>
        n.data.nodeType === "OFFICE" ||
        n.data.nodeType === "STUDENT_DEPARTMENT"
    ).length
    const newNode: WorkflowFlowNode = {
      id: `stage_new_${idCounterRef.current}`,
      type: "STUDENT_DEPARTMENT",
      position: {
        x: 340 + (stageNodeCount % 3) * 60,
        y: 120 + (stageNodeCount % 4) * 120,
      },
      deletable: true,
      data: {
        nodeType: "STUDENT_DEPARTMENT",
        officeId: null,
        officeName: null,
        officeType: null,
        hasInactiveOffice: false,
      },
    }

    setNodes((prev) => [...prev, newNode])
    setSelectedEdgeId(null)
    setSelectedNodeId(newNode.id)
    setIsDirty(true)
  }

  function handleConnectNodes() {
    if (isReadOnly || !connectSource || !connectTarget) return
    const conn: Connection = {
      source: connectSource,
      target: connectTarget,
      sourceHandle: null,
      targetHandle: null,
    }
    if (!isValidConnection(conn)) {
      toast.error(
        "Invalid connection: avoid self-loops, incoming to START, or outgoing from END."
      )
      return
    }
    const newEdge = createNewEdgeObject(connectSource, connectTarget)
    setEdges((prev) => [...prev, newEdge])
    setSelectedNodeId(null)
    setSelectedEdgeId(newEdge.id)
    setIsDirty(true)
  }

  function handleAutoLayout() {
    if (isReadOnly) return
    setNodes((prev) => autoLayoutWorkflowNodes(prev, edges))
    setIsDirty(true)
    void fitView({ padding: 0.2 })
  }

  function handleDeleteNode(nodeId: string) {
    if (isReadOnly || nonDeletableNodeIds.has(nodeId)) return
    setNodes((prev) => prev.filter((n) => n.id !== nodeId))
    setEdges((prev) =>
      prev.filter((e) => e.source !== nodeId && e.target !== nodeId)
    )
    if (selectedNodeId === nodeId) {
      setSelectedNodeId(null)
    }
    setIsDirty(true)
  }

  function handleReassignOffice(nodeId: string, newOfficeIdRaw: string) {
    if (isReadOnly) return
    const officeId = Number(newOfficeIdRaw)
    const office = activeOfficeMap.get(officeId)
    if (!office) return
    setNodes((prev) =>
      prev.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              data: {
                ...n.data,
                officeId: office.id,
                officeName: office.name,
                officeType: office.office_type,
                hasInactiveOffice: false,
              },
            }
          : n
      )
    )
    setIsDirty(true)
  }

  function updateEdgeData(
    edgeId: string,
    updater: (prev: {
      priority: number
      condition: WorkflowEdgeConditionDraft | null
    }) => {
      priority: number
      condition: WorkflowEdgeConditionDraft | null
    }
  ) {
    if (isReadOnly) return
    setEdges((prev) =>
      prev.map((edge) => {
        if (edge.id !== edgeId) return edge
        const nextData = updater({
          priority: edge.data?.priority ?? 0,
          condition: edge.data?.condition ?? null,
        })
        return {
          ...edge,
          data: nextData,
        }
      })
    )
    setIsDirty(true)
  }

  function handleDeleteEdge(edgeId: string) {
    if (isReadOnly) return
    setEdges((prev) => prev.filter((e) => e.id !== edgeId))
    if (selectedEdgeId === edgeId) {
      setSelectedEdgeId(null)
    }
    setIsDirty(true)
  }

  function handleBackToForm() {
    if (!isReadOnly && isDirty) {
      setLeaveDialogOpen(true)
      return
    }
    navigate(`/office/forms/${detail.id}`)
  }

  const canPublish =
    !isReadOnly &&
    !isDirty &&
    detail.nodes.length > 0 &&
    validationIssues.length === 0 &&
    !publishMutation.isPending

  const connectableSources = displayNodes.filter(
    (n) => n.data.nodeType !== "END"
  )
  const connectableTargets = displayNodes.filter(
    (n) => n.data.nodeType !== "START"
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2"
              onClick={handleBackToForm}
            >
              <ArrowLeft className="size-4" />
              Back to Form
            </Button>
            <FormLifecycleBadge
              isPublished={detail.is_published}
              isClosed={detail.is_closed}
            />
            {!isReadOnly && isDirty ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              >
                Unsaved changes
              </Badge>
            ) : null}
          </div>

          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <GitBranch className="size-5 text-primary" />
            Workflow Designer — {detail.title}
          </h1>
          <p className="text-sm text-muted-foreground">
            Design sequential or conditional approval stages from START to END.
          </p>
        </div>

        <div className="flex flex-wrap items-start gap-2">
          {isReadOnly ? (
            detail.is_closed ? (
              <Button
                type="button"
                disabled={statusMutation.isPending}
                onClick={() => {
                  setStatusError(null)
                  statusMutation.mutate(false)
                }}
              >
                {statusMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : null}
                Reopen Form
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  setStatusError(null)
                  setCloseDialogOpen(true)
                }}
              >
                Close Form
              </Button>
            )
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={validationIssues.length > 0 || saveMutation.isPending}
                onClick={() => {
                  setSaveError(null)
                  saveMutation.mutate()
                }}
              >
                {saveMutation.isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                Save Workflow
              </Button>

              <div className="flex flex-col items-end gap-1">
                <Button
                  type="button"
                  disabled={!canPublish}
                  title={
                    isDirty
                      ? "Save workflow before publishing"
                      : "Publish form"
                  }
                  onClick={() => {
                    setPublishError(null)
                    setPublishDialogOpen(true)
                  }}
                >
                  <Rocket className="size-4" />
                  Publish Form
                </Button>
                {isDirty ? (
                  <span className="text-[11px] text-amber-700 dark:text-amber-300">
                    Save workflow before publishing
                  </span>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>

      {isReadOnly ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sm text-sky-800 dark:text-sky-200"
          role="status"
        >
          <Lock className="size-4 shrink-0" />
          <span>
            This form is published. You can click any stage or connection to
            inspect its routing conditions, but changes are locked.
          </span>
        </div>
      ) : null}

      {saveError ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{saveError}</span>
        </div>
      ) : null}

      {statusError && !closeDialogOpen ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          role="alert"
        >
          <AlertCircle className="size-4 shrink-0" />
          <span>{statusError}</span>
        </div>
      ) : null}

      {!isReadOnly ? (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-5 xl:flex-row xl:items-end xl:justify-between">
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor="workflow-add-office-select">Office Stage</Label>
                <Select
                  value={defaultOfficeId}
                  onValueChange={setOfficeToAdd}
                  disabled={activeOffices.length === 0}
                >
                  <SelectTrigger
                    id="workflow-add-office-select"
                    className="w-[230px]"
                  >
                    <SelectValue placeholder="Select an office..." />
                  </SelectTrigger>
                  <SelectContent>
                    {activeOffices.map((office) => (
                      <SelectItem key={office.id} value={String(office.id)}>
                        {office.name} (
                        {office.office_type === "DEPARTMENT" ? "Dept" : "Admin"}
                        )
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={!defaultOfficeId}
                onClick={handleAddOfficeStage}
              >
                <Plus className="size-4" />
                Add Office Stage
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddStudentDepartmentStage}
              >
                <GraduationCap className="size-4" />
                Student&apos;s Department (Dynamic)
              </Button>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor="workflow-connect-source">From Stage</Label>
                <Select value={connectSource} onValueChange={setConnectSource}>
                  <SelectTrigger
                    id="workflow-connect-source"
                    className="w-[180px]"
                  >
                    <SelectValue placeholder="Source stage..." />
                  </SelectTrigger>
                  <SelectContent>
                    {connectableSources.map((node) => (
                      <SelectItem key={node.id} value={node.id}>
                        {getNodeDisplayLabel(node)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="workflow-connect-target">To Stage</Label>
                <Select value={connectTarget} onValueChange={setConnectTarget}>
                  <SelectTrigger
                    id="workflow-connect-target"
                    className="w-[180px]"
                  >
                    <SelectValue placeholder="Target stage..." />
                  </SelectTrigger>
                  <SelectContent>
                    {connectableTargets.map((node) => (
                      <SelectItem key={node.id} value={node.id}>
                        {getNodeDisplayLabel(node)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                type="button"
                variant="outline"
                disabled={!connectSource || !connectTarget}
                onClick={handleConnectNodes}
              >
                Connect
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={handleAutoLayout}
              >
                <LayoutGrid className="size-4" />
                Auto Layout
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8">
          <div className="h-[520px] w-full overflow-hidden rounded-xl border bg-card">
            <ReactFlow
              nodes={displayNodes}
              edges={displayEdges}
              nodeTypes={workflowNodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onNodeDragStop={() => {
                if (!isReadOnly) {
                  setIsDirty(true)
                }
              }}
              onNodeClick={(_event, node) => {
                setSelectedEdgeId(null)
                setSelectedNodeId(node.id)
              }}
              onEdgeClick={(_event, edge) => {
                setSelectedNodeId(null)
                setSelectedEdgeId(edge.id)
              }}
              onPaneClick={() => {
                setSelectedNodeId(null)
                setSelectedEdgeId(null)
              }}
              nodesDraggable={!isReadOnly}
              nodesConnectable={!isReadOnly}
              elementsSelectable={true}
              deleteKeyCode={isReadOnly ? null : ["Backspace", "Delete"]}
              fitView
            >
              <Background />
              <Controls />
              <MiniMap />
            </ReactFlow>
          </div>
        </div>

        <div className="space-y-4 lg:col-span-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">Workflow Validation</CardTitle>
                {validationIssues.length === 0 ? (
                  <Badge
                    variant="outline"
                    className="gap-1 border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="size-3.5" />
                    Valid Workflow DAG
                  </Badge>
                ) : (
                  <Badge variant="destructive">
                    {validationIssues.length} Validation{" "}
                    {validationIssues.length === 1 ? "Issue" : "Issues"}
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {validationIssues.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  All nodes are reachable, acyclic, and define fallback routing
                  rules.
                </p>
              ) : (
                <ul className="space-y-1.5 text-xs text-destructive">
                  {validationIssues.map((issue, idx) => (
                    <li key={idx} className="flex items-start gap-1.5">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Stages &amp; Connections</CardTitle>
              <CardDescription className="text-xs">
                Select any node or edge to inspect or configure its settings.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  Stages ({displayNodes.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {displayNodes.map((node) => (
                    <Button
                      key={node.id}
                      type="button"
                      size="xs"
                      variant={
                        selectedNodeId === node.id ? "default" : "outline"
                      }
                      className={cn(
                        node.data.hasError &&
                          selectedNodeId !== node.id &&
                          "border-destructive text-destructive"
                      )}
                      onClick={() => {
                        setSelectedEdgeId(null)
                        setSelectedNodeId(node.id)
                      }}
                    >
                      {getNodeDisplayLabel(node)}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  Connections ({displayEdges.length})
                </p>
                {displayEdges.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No connections yet.
                  </p>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {displayEdges.map((edge) => {
                      const src = nodeMap.get(edge.source)
                      const dst = nodeMap.get(edge.target)
                      const label = `${src ? getNodeDisplayLabel(src) : edge.source} → ${dst ? getNodeDisplayLabel(dst) : edge.target} (${edge.label ?? "Fallback"})`
                      return (
                        <Button
                          key={edge.id}
                          type="button"
                          size="xs"
                          variant={
                            selectedEdgeId === edge.id ? "default" : "outline"
                          }
                          className={cn(
                            "h-auto justify-start py-1.5 text-left whitespace-normal",
                            edge.data?.hasError &&
                              selectedEdgeId !== edge.id &&
                              "border-destructive text-destructive"
                          )}
                          onClick={() => {
                            setSelectedNodeId(null)
                            setSelectedEdgeId(edge.id)
                          }}
                        >
                          {label}
                        </Button>
                      )
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {selectedNode ? (
            <NodeInspectorCard
              node={selectedNode}
              edges={displayEdges}
              nodeMap={nodeMap}
              activeOffices={activeOffices}
              isReadOnly={isReadOnly}
              onReassignOffice={handleReassignOffice}
              onDeleteNode={handleDeleteNode}
              onSelectEdge={(id) => {
                setSelectedNodeId(null)
                setSelectedEdgeId(id)
              }}
            />
          ) : null}

          {selectedEdge ? (
            <EdgeInspectorCard
              edge={selectedEdge}
              nodeMap={nodeMap}
              conditionFieldOptions={conditionFieldOptions}
              conditionFieldMap={conditionFieldMap}
              fieldsSchema={detail.fields_schema}
              activeDepartments={activeDepartments}
              isReadOnly={isReadOnly}
              onUpdateEdge={updateEdgeData}
              onDeleteEdge={handleDeleteEdge}
            />
          ) : null}
        </div>
      </div>

      <Dialog
        open={publishDialogOpen}
        onOpenChange={(nextOpen) => {
          setPublishDialogOpen(nextOpen)
          if (!nextOpen) setPublishError(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Publish Form</DialogTitle>
            <DialogDescription>
              Publishing permanently freezes{" "}
              <span className="font-medium text-foreground">
                {detail.title}
              </span>{" "}
              and its approval workflow. You will not be able to edit stages or
              transitions afterward.
            </DialogDescription>
          </DialogHeader>

          {publishError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{publishError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPublishDialogOpen(false)
                setPublishError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={publishMutation.isPending}
              onClick={() => {
                setPublishError(null)
                publishMutation.mutate()
              }}
            >
              {publishMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Publish
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={closeDialogOpen}
        onOpenChange={(nextOpen) => {
          setCloseDialogOpen(nextOpen)
          if (!nextOpen) setStatusError(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Close Form Submissions</DialogTitle>
            <DialogDescription>
              Closing{" "}
              <span className="font-medium text-foreground">
                {detail.title}
              </span>{" "}
              hides it from students and blocks new submissions while keeping
              existing in-flight applications active.
            </DialogDescription>
          </DialogHeader>

          {statusError ? (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
              role="alert"
            >
              <AlertCircle className="size-4 shrink-0" />
              <span>{statusError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCloseDialogOpen(false)
                setStatusError(null)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={statusMutation.isPending}
              onClick={() => {
                setStatusError(null)
                statusMutation.mutate(true)
              }}
            >
              {statusMutation.isPending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : null}
              Confirm Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={leaveDialogOpen} onOpenChange={setLeaveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Unsaved Workflow Changes</DialogTitle>
            <DialogDescription>
              You have unsaved workflow changes. Leaving now will discard your
              edits.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setLeaveDialogOpen(false)}
            >
              Stay and Save
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setLeaveDialogOpen(false)
                navigate(`/office/forms/${detail.id}`)
              }}
            >
              Leave Without Saving
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

interface NodeInspectorCardProps {
  node: WorkflowFlowNode
  edges: WorkflowFlowEdge[]
  nodeMap: Map<string, WorkflowFlowNode>
  activeOffices: OfficeDropdownResponse[]
  isReadOnly: boolean
  onReassignOffice: (nodeId: string, officeIdRaw: string) => void
  onDeleteNode: (nodeId: string) => void
  onSelectEdge: (edgeId: string) => void
}

function NodeInspectorCard({
  node,
  edges,
  nodeMap,
  activeOffices,
  isReadOnly,
  onReassignOffice,
  onDeleteNode,
  onSelectEdge,
}: NodeInspectorCardProps) {
  const outgoing = edges.filter((e) => e.source === node.id)

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">
          Stage Inspector: {getNodeDisplayLabel(node)}
        </CardTitle>
        <CardDescription className="text-xs">
          {node.data.nodeType === "START"
            ? "Entry point triggered immediately upon student submission (cannot be deleted)."
            : node.data.nodeType === "END"
              ? "Terminal approval node completing the application as APPROVED (cannot be deleted)."
              : node.data.nodeType === "STUDENT_DEPARTMENT"
                ? "Dynamically routes at submission or advancement time to the applicant student's home department office."
                : "Office approval stage."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {node.data.nodeType === "STUDENT_DEPARTMENT" ? (
          <p className="rounded-md border border-violet-200 bg-violet-50/70 p-2.5 text-xs text-violet-900 dark:border-violet-900/60 dark:bg-violet-950/30 dark:text-violet-200">
            Target office is resolved dynamically from each student&apos;s
            department when the application reaches this stage.
          </p>
        ) : null}
        {node.data.nodeType === "OFFICE" ? (
          <div className="space-y-1.5">
            <Label htmlFor="node-inspector-office">Assigned Office</Label>
            <Select
              disabled={isReadOnly}
              value={node.data.officeId !== null ? String(node.data.officeId) : ""}
              onValueChange={(val) => onReassignOffice(node.id, val)}
            >
              <SelectTrigger id="node-inspector-office" className="w-full">
                <SelectValue placeholder="Choose office..." />
              </SelectTrigger>
              <SelectContent>
                {node.data.hasInactiveOffice && node.data.officeId !== null ? (
                  <SelectItem value={String(node.data.officeId)}>
                    Inactive Office #{node.data.officeId}
                  </SelectItem>
                ) : null}
                {activeOffices.map((office) => (
                  <SelectItem key={office.id} value={String(office.id)}>
                    {office.name} (
                    {office.office_type === "DEPARTMENT" ? "Dept" : "Admin"})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            Outgoing Connections ({outgoing.length})
          </p>
          {outgoing.length === 0 ? (
            <p className="text-xs text-muted-foreground">None</p>
          ) : (
            <ul className="space-y-1">
              {outgoing.map((edge) => {
                const target = nodeMap.get(edge.target)
                return (
                  <li key={edge.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-auto justify-start px-1.5 py-1 text-left"
                      onClick={() => onSelectEdge(edge.id)}
                    >
                      → {target ? getNodeDisplayLabel(target) : edge.target} (
                      {edge.label ?? "Fallback"})
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        {!isReadOnly &&
        (node.data.nodeType === "OFFICE" ||
          node.data.nodeType === "STUDENT_DEPARTMENT") ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full"
            onClick={() => onDeleteNode(node.id)}
          >
            <Trash2 className="size-3.5" />
            Delete Stage
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}

interface EdgeInspectorCardProps {
  edge: WorkflowFlowEdge
  nodeMap: Map<string, WorkflowFlowNode>
  conditionFieldOptions: ConditionFieldOption[]
  conditionFieldMap: Map<string, ConditionFieldOption>
  fieldsSchema: FormFieldSchema[]
  activeDepartments: OfficeDropdownResponse[]
  isReadOnly: boolean
  onUpdateEdge: (
    edgeId: string,
    updater: (prev: {
      priority: number
      condition: WorkflowEdgeConditionDraft | null
    }) => {
      priority: number
      condition: WorkflowEdgeConditionDraft | null
    }
  ) => void
  onDeleteEdge: (edgeId: string) => void
}

function buildConditionFromRules(
  logic: CompoundConditionLogic,
  rules: WorkflowConditionDraft[]
): WorkflowEdgeConditionDraft | null {
  if (rules.length === 0) return null
  if (rules.length === 1) return rules[0]
  return { logic, rules }
}

function EdgeInspectorCard({
  edge,
  nodeMap,
  conditionFieldOptions,
  conditionFieldMap,
  activeDepartments,
  isReadOnly,
  onUpdateEdge,
  onDeleteEdge,
}: EdgeInspectorCardProps) {
  const srcNode = nodeMap.get(edge.source)
  const dstNode = nodeMap.get(edge.target)
  const priority = edge.data?.priority ?? 0
  const condition = edge.data?.condition ?? null
  const { logic, rules } = getConditionRules(condition)

  const contextFields = conditionFieldOptions.filter(
    (f) => f.source === "context"
  )
  const formFields = conditionFieldOptions.filter((f) => f.source === "form")

  function handleSetMode(mode: "FALLBACK" | "CONDITIONAL") {
    if (mode === "FALLBACK") {
      onUpdateEdge(edge.id, () => ({ priority: 0, condition: null }))
      return
    }
    if (condition !== null) return
    const defaultField = conditionFieldOptions[0]
    onUpdateEdge(edge.id, (prev) => ({
      priority: prev.priority,
      condition: defaultField
        ? defaultConditionForField(defaultField, activeDepartments)
        : { field: "", op: "==", value: "" },
    }))
  }

  function handleLogicChange(nextLogic: CompoundConditionLogic) {
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(nextLogic, current.rules),
      }
    })
  }

  function handleRuleFieldChange(ruleIndex: number, nextFieldId: string) {
    const meta = conditionFieldMap.get(nextFieldId)
    if (!meta) return
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      const nextRule = defaultConditionForField(meta, activeDepartments)
      const nextRules = current.rules.map((r, idx) =>
        idx === ruleIndex ? nextRule : r
      )
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(current.logic, nextRules),
      }
    })
  }

  function handleRuleOperatorChange(
    ruleIndex: number,
    nextOp: WorkflowConditionOp
  ) {
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      const targetRule = current.rules[ruleIndex]
      if (!targetRule) return prev
      const fieldMeta = conditionFieldMap.get(targetRule.field) ?? null
      const nextIsList = nextOp === "in" || nextOp === "not_in"
      const prevIsList = targetRule.op === "in" || targetRule.op === "not_in"
      let nextValue = targetRule.value
      let nextRawValue = targetRule.rawValue

      if (nextIsList && !prevIsList) {
        if (fieldMeta?.valueKind === "number") {
          const parsed =
            typeof targetRule.value === "number" ? targetRule.value : null
          nextValue = parsed !== null ? [parsed] : []
          nextRawValue = parsed !== null ? String(parsed) : ""
        } else if (fieldMeta?.valueKind === "student_year") {
          const yr =
            typeof targetRule.value === "number" ? targetRule.value : 1
          nextValue = [yr]
        } else if (fieldMeta?.valueKind === "student_department") {
          const dept =
            typeof targetRule.value === "number"
              ? targetRule.value
              : (activeDepartments[0]?.id ?? 1)
          nextValue = [dept]
        } else {
          const strVal =
            typeof targetRule.value === "string"
              ? targetRule.value.trim()
              : ""
          nextValue = strVal ? [strVal] : []
          nextRawValue = strVal
        }
      } else if (!nextIsList && prevIsList) {
        const arr = Array.isArray(targetRule.value) ? targetRule.value : []
        if (fieldMeta?.valueKind === "number") {
          const first = typeof arr[0] === "number" ? arr[0] : null
          nextValue = first !== null ? first : ""
          nextRawValue = first !== null ? String(first) : ""
        } else if (fieldMeta?.valueKind === "student_year") {
          nextValue = typeof arr[0] === "number" ? arr[0] : 1
        } else if (fieldMeta?.valueKind === "student_department") {
          nextValue =
            typeof arr[0] === "number"
              ? arr[0]
              : (activeDepartments[0]?.id ?? 1)
        } else {
          const first = typeof arr[0] === "string" ? arr[0] : ""
          nextValue = first
          nextRawValue = first
        }
      }

      const updatedRule: WorkflowConditionDraft = {
        field: targetRule.field,
        op: nextOp,
        value: nextValue,
        rawValue: nextRawValue,
      }
      const nextRules = current.rules.map((r, idx) =>
        idx === ruleIndex ? updatedRule : r
      )
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(current.logic, nextRules),
      }
    })
  }

  function handleRuleValueChange(
    ruleIndex: number,
    nextValue: WorkflowConditionSchema["value"],
    nextRaw?: string
  ) {
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      const nextRules = current.rules.map((r, idx) =>
        idx === ruleIndex ? { ...r, value: nextValue, rawValue: nextRaw } : r
      )
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(current.logic, nextRules),
      }
    })
  }

  function handleAddRule() {
    if (isReadOnly) return
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      if (current.rules.length >= 10) return prev
      const usedFields = new Set(current.rules.map((r) => r.field))
      const nextField =
        conditionFieldOptions.find((opt) => !usedFields.has(opt.id)) ??
        conditionFieldOptions[0]
      const newRule: WorkflowConditionDraft = nextField
        ? defaultConditionForField(nextField, activeDepartments)
        : { field: "", op: "==", value: "" }
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(current.logic, [
          ...current.rules,
          newRule,
        ]),
      }
    })
  }

  function handleRemoveRule(ruleIndex: number) {
    if (isReadOnly) return
    onUpdateEdge(edge.id, (prev) => {
      const current = getConditionRules(prev.condition)
      if (current.rules.length <= 1) return prev
      const nextRules = current.rules.filter((_, idx) => idx !== ruleIndex)
      return {
        priority: prev.priority,
        condition: buildConditionFromRules(current.logic, nextRules),
      }
    })
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Connection Inspector</CardTitle>
        <CardDescription className="text-xs">
          {srcNode ? getNodeDisplayLabel(srcNode) : edge.source} &rarr;{" "}
          {dstNode ? getNodeDisplayLabel(dstNode) : edge.target}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label>Transition Type</Label>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              size="sm"
              disabled={isReadOnly}
              variant={condition === null ? "default" : "outline"}
              onClick={() => handleSetMode("FALLBACK")}
            >
              Fallback
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isReadOnly}
              variant={condition !== null ? "default" : "outline"}
              onClick={() => handleSetMode("CONDITIONAL")}
            >
              Conditional
            </Button>
          </div>
        </div>

        {condition !== null ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="edge-inspector-priority">
                Priority (lower evaluates first)
              </Label>
              <Input
                id="edge-inspector-priority"
                type="number"
                min={0}
                max={1000}
                disabled={isReadOnly}
                value={String(priority)}
                onChange={(e) => {
                  const parsed = Number.parseInt(e.target.value, 10)
                  onUpdateEdge(edge.id, (prev) => ({
                    ...prev,
                    priority: Number.isFinite(parsed) ? parsed : 0,
                  }))
                }}
              />
            </div>

            {rules.length > 1 ? (
              <div className="space-y-1.5">
                <Label>Condition Logic</Label>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={logic === "AND" ? "default" : "outline"}
                    onClick={() => handleLogicChange("AND")}
                  >
                    Match ALL (AND)
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isReadOnly}
                    variant={logic === "OR" ? "default" : "outline"}
                    onClick={() => handleLogicChange("OR")}
                  >
                    Match ANY (OR)
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-3">
              {rules.map((rule, ruleIdx) => {
                const isSingle = rules.length === 1
                const fieldSelectId = isSingle
                  ? "edge-inspector-field"
                  : `edge-inspector-field-${ruleIdx + 1}`
                const opSelectId = isSingle
                  ? "edge-inspector-operator"
                  : `edge-inspector-operator-${ruleIdx + 1}`
                const valueInputId = isSingle
                  ? "edge-inspector-value"
                  : `edge-inspector-value-${ruleIdx + 1}`

                const activeFieldMeta =
                  conditionFieldMap.get(rule.field) ?? null
                const isStaleField = Boolean(
                  rule.field !== "" && !activeFieldMeta
                )
                const allowedOps = activeFieldMeta?.allowedOps ?? [
                  "==",
                  "!=",
                  "in",
                  "not_in",
                ]
                const isListOp = rule.op === "in" || rule.op === "not_in"

                return (
                  <div
                    key={ruleIdx}
                    data-testid={`condition-rule-${ruleIdx + 1}`}
                    className={
                      isSingle
                        ? "space-y-3"
                        : "space-y-3 rounded-md border bg-muted/20 p-3"
                    }
                  >
                    {!isSingle ? (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-muted-foreground">
                          Rule {ruleIdx + 1}
                        </span>
                        {!isReadOnly ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={`Remove rule ${ruleIdx + 1}`}
                            onClick={() => handleRemoveRule(ruleIdx)}
                          >
                            <Trash2 className="size-3" />
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="space-y-1.5">
                      <Label htmlFor={fieldSelectId}>Condition Field</Label>
                      <Select
                        disabled={isReadOnly}
                        value={rule.field}
                        onValueChange={(nextFieldId) =>
                          handleRuleFieldChange(ruleIdx, nextFieldId)
                        }
                      >
                        <SelectTrigger id={fieldSelectId} className="w-full">
                          <SelectValue placeholder="Choose field..." />
                        </SelectTrigger>
                        <SelectContent>
                          {isStaleField ? (
                            <SelectItem value={rule.field}>
                              {rule.field} (Removed / Unknown)
                            </SelectItem>
                          ) : null}
                          <SelectGroup>
                            <SelectLabel>Student Context</SelectLabel>
                            {contextFields.map((opt) => (
                              <SelectItem key={opt.id} value={opt.id}>
                                {opt.label} ({opt.id})
                              </SelectItem>
                            ))}
                          </SelectGroup>
                          {formFields.length > 0 ? (
                            <SelectGroup>
                              <SelectLabel>Form Fields</SelectLabel>
                              {formFields.map((opt) => (
                                <SelectItem key={opt.id} value={opt.id}>
                                  {opt.label} ({opt.id})
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ) : null}
                        </SelectContent>
                      </Select>
                      {isStaleField ? (
                        <p className="text-xs text-destructive">
                          This field is not in the form schema. Select a valid
                          field.
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor={opSelectId}>Operator</Label>
                      <Select
                        disabled={isReadOnly}
                        value={rule.op}
                        onValueChange={(val) =>
                          handleRuleOperatorChange(
                            ruleIdx,
                            val as WorkflowConditionOp
                          )
                        }
                      >
                        <SelectTrigger id={opSelectId} className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {allowedOps.map((op) => (
                            <SelectItem key={op} value={op}>
                              {op}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <ConditionValueEditor
                      inputId={valueInputId}
                      condition={rule}
                      fieldMeta={activeFieldMeta}
                      isListOp={isListOp}
                      activeDepartments={activeDepartments}
                      isReadOnly={isReadOnly}
                      onChange={(nextValue, nextRaw) =>
                        handleRuleValueChange(ruleIdx, nextValue, nextRaw)
                      }
                    />
                  </div>
                )
              })}
            </div>

            {!isReadOnly && rules.length < 10 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                onClick={handleAddRule}
              >
                <Plus className="size-3.5" />
                Add Rule
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Taken automatically when no higher-priority conditional branch
            matches.
          </p>
        )}

        {!isReadOnly ? (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full"
            onClick={() => onDeleteEdge(edge.id)}
          >
            <Trash2 className="size-3.5" />
            Delete Connection
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}

interface ConditionValueEditorProps {
  inputId?: string
  condition: WorkflowConditionDraft
  fieldMeta: ConditionFieldOption | null
  isListOp: boolean
  activeDepartments: OfficeDropdownResponse[]
  isReadOnly: boolean
  onChange: (
    nextValue: WorkflowConditionSchema["value"],
    nextRaw?: string
  ) => void
}

function ConditionValueEditor({
  inputId = "edge-inspector-value",
  condition,
  fieldMeta,
  isListOp,
  activeDepartments,
  isReadOnly,
  onChange,
}: ConditionValueEditorProps) {
  const kind = fieldMeta?.valueKind ?? "text"

  if (kind === "checkbox") {
    const boolStr = condition.value === true ? "true" : "false"
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Condition Value</Label>
        <Select
          disabled={isReadOnly}
          value={boolStr}
          onValueChange={(val) => onChange(val === "true")}
        >
          <SelectTrigger id={inputId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="true">True (Checked)</SelectItem>
            <SelectItem value="false">False (Unchecked)</SelectItem>
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (kind === "student_year") {
    if (isListOp) {
      const selectedYears = Array.isArray(condition.value)
        ? condition.value.filter((v): v is number => typeof v === "number")
        : []
      return (
        <div className="space-y-1.5">
          <Label>Allowed Academic Years</Label>
          <div className="flex flex-wrap gap-2">
            {ACADEMIC_YEARS_OPTIONS.map((yr) => {
              const checked = selectedYears.includes(yr)
              return (
                <label
                  key={yr}
                  className="flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    disabled={isReadOnly}
                    checked={checked}
                    onChange={() => {
                      const next = checked
                        ? selectedYears.filter((x) => x !== yr)
                        : [...selectedYears, yr].sort((a, b) => a - b)
                      onChange(next)
                    }}
                  />
                  <span>Year {yr}</span>
                </label>
              )
            })}
          </div>
        </div>
      )
    }

    const currentYear =
      typeof condition.value === "number" ? String(condition.value) : "1"
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Academic Year</Label>
        <Select
          disabled={isReadOnly}
          value={currentYear}
          onValueChange={(val) => onChange(Number(val))}
        >
          <SelectTrigger id={inputId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACADEMIC_YEARS_OPTIONS.map((yr) => (
              <SelectItem key={yr} value={String(yr)}>
                Year {yr}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (kind === "student_department") {
    const activeIds = new Set(activeDepartments.map((d) => d.id))
    if (isListOp) {
      const selectedDepts = Array.isArray(condition.value)
        ? condition.value.filter((v): v is number => typeof v === "number")
        : []
      const staleDepts = selectedDepts.filter((id) => !activeIds.has(id))
      return (
        <div className="space-y-1.5">
          <Label>Target Departments</Label>
          <div className="space-y-1.5 rounded border p-2">
            {staleDepts.map((id) => (
              <label
                key={id}
                className="flex cursor-pointer items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300"
              >
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked
                  onChange={() =>
                    onChange(selectedDepts.filter((x) => x !== id))
                  }
                />
                <span>Inactive Department #{id}</span>
              </label>
            ))}
            {activeDepartments.map((dept) => {
              const checked = selectedDepts.includes(dept.id)
              return (
                <label
                  key={dept.id}
                  className="flex cursor-pointer items-center gap-1.5 text-xs"
                >
                  <input
                    type="checkbox"
                    disabled={isReadOnly}
                    checked={checked}
                    onChange={() => {
                      const next = checked
                        ? selectedDepts.filter((x) => x !== dept.id)
                        : [...selectedDepts, dept.id].sort((a, b) => a - b)
                      onChange(next)
                    }}
                  />
                  <span>{dept.name}</span>
                </label>
              )
            })}
          </div>
        </div>
      )
    }

    const currentDeptId =
      typeof condition.value === "number" ? condition.value : null
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Department</Label>
        <Select
          disabled={isReadOnly}
          value={currentDeptId !== null ? String(currentDeptId) : ""}
          onValueChange={(val) => onChange(Number(val))}
        >
          <SelectTrigger id={inputId} className="w-full">
            <SelectValue placeholder="Choose department..." />
          </SelectTrigger>
          <SelectContent>
            {currentDeptId !== null && !activeIds.has(currentDeptId) ? (
              <SelectItem value={String(currentDeptId)}>
                Inactive Department #{currentDeptId}
              </SelectItem>
            ) : null}
            {activeDepartments.map((dept) => (
              <SelectItem key={dept.id} value={String(dept.id)}>
                {dept.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (kind === "select") {
    const definedOptions = fieldMeta?.options ?? []
    const optionSet = new Set(definedOptions)
    if (isListOp) {
      const selectedOpts = Array.isArray(condition.value)
        ? condition.value.filter((v): v is string => typeof v === "string")
        : []
      const staleOpts = selectedOpts.filter((o) => !optionSet.has(o))
      return (
        <div className="space-y-1.5">
          <Label>Matching Options</Label>
          <div className="space-y-1.5 rounded border p-2">
            {staleOpts.map((opt) => (
              <label
                key={opt}
                className="flex cursor-pointer items-center gap-1.5 text-xs text-destructive"
              >
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked
                  onChange={() =>
                    onChange(selectedOpts.filter((x) => x !== opt))
                  }
                />
                <span>{opt} (removed)</span>
              </label>
            ))}
            {definedOptions.map((opt) => {
              const checked = selectedOpts.includes(opt)
              return (
                <label
                  key={opt}
                  className="flex cursor-pointer items-center gap-1.5 text-xs"
                >
                  <input
                    type="checkbox"
                    disabled={isReadOnly}
                    checked={checked}
                    onChange={() => {
                      const next = checked
                        ? selectedOpts.filter((x) => x !== opt)
                        : [...selectedOpts, opt]
                      onChange(next)
                    }}
                  />
                  <span>{opt}</span>
                </label>
              )
            })}
          </div>
        </div>
      )
    }

    const currentOpt = typeof condition.value === "string" ? condition.value : ""
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Option Value</Label>
        <Select
          disabled={isReadOnly}
          value={currentOpt}
          onValueChange={(val) => onChange(val)}
        >
          <SelectTrigger id={inputId} className="w-full">
            <SelectValue placeholder="Choose option..." />
          </SelectTrigger>
          <SelectContent>
            {currentOpt && !optionSet.has(currentOpt) ? (
              <SelectItem value={currentOpt}>{currentOpt} (removed)</SelectItem>
            ) : null}
            {definedOptions.map((opt) => (
              <SelectItem key={opt} value={opt}>
                {opt}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    )
  }

  if (kind === "number") {
    const rawDisplay =
      condition.rawValue ??
      (Array.isArray(condition.value)
        ? condition.value.map(String).join(", ")
        : typeof condition.value === "number" || typeof condition.value === "string"
          ? String(condition.value)
          : "")

    if (isListOp) {
      return (
        <div className="space-y-1.5">
          <Label htmlFor={inputId}>
            Numeric Values (comma-separated)
          </Label>
          <Input
            id={inputId}
            disabled={isReadOnly}
            placeholder="e.g. 1000, 2500"
            value={rawDisplay}
            onChange={(e) => {
              const raw = e.target.value
              const parsedList = parseFiniteNumberList(raw)
              if (parsedList !== null) {
                onChange(parsedList, raw)
              } else {
                const trimmed = raw.trim()
                onChange(trimmed ? [trimmed] : [], raw)
              }
            }}
          />
        </div>
      )
    }

    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>Numeric Value</Label>
        <Input
          id={inputId}
          type="text"
          inputMode="decimal"
          disabled={isReadOnly}
          placeholder="e.g. 5000"
          value={rawDisplay}
          onChange={(e) => {
            const raw = e.target.value
            const parsed = parseFiniteNumber(raw)
            onChange(parsed !== null ? parsed : raw.trim(), raw)
          }}
        />
      </div>
    )
  }

  // text / textarea / date
  if (isListOp) {
    const rawDisplay =
      condition.rawValue ??
      (Array.isArray(condition.value) ? condition.value.map(String).join(", ") : "")
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId}>
          Values (comma-separated)
        </Label>
        <Input
          id={inputId}
          disabled={isReadOnly}
          placeholder="e.g. Urgent, Medical"
          value={rawDisplay}
          onChange={(e) => {
            const raw = e.target.value
            const items = raw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
            onChange(items, raw)
          }}
        />
      </div>
    )
  }

  const strValue =
    typeof condition.value === "string" ? condition.value : ""
  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId}>Condition Value</Label>
      <Input
        id={inputId}
        type={kind === "date" ? "date" : "text"}
        disabled={isReadOnly}
        value={strValue}
        onChange={(e) => onChange(e.target.value, e.target.value)}
      />
    </div>
  )
}

export function OfficeWorkflowEditorPage() {
  const { formId } = useParams<{ formId: string }>()
  const parsedFormId = parsePositiveInt(formId)

  const detailQuery = useQuery({
    queryKey: ["forms", parsedFormId],
    queryFn: ({ signal }) => {
      if (parsedFormId === null) {
        throw new Error("Invalid form ID")
      }
      return getFormDetail(parsedFormId, signal)
    },
    enabled: parsedFormId !== null,
  })

  const officesQuery = useQuery({
    queryKey: ["office", "workflow-offices"],
    queryFn: ({ signal }) => listWorkflowOffices(signal),
  })

  if (parsedFormId === null) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle>Invalid Form ID</CardTitle>
          <CardDescription>
            The requested form identifier is invalid.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/office/forms">
              <ArrowLeft className="size-4" />
              Back to Forms
            </Link>
          </Button>
        </CardContent>
      </Card>
    )
  }

  if (detailQuery.isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Loading workflow designer...
      </div>
    )
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <Card className="border-destructive/40 bg-destructive/5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <AlertCircle className="size-4" />
            Unable to Load Workflow
          </CardTitle>
          <CardDescription>
            {getErrorMessage(
              detailQuery.error,
              "Failed to load form workflow details."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to="/office/forms">
              <ArrowLeft className="size-4" />
              Back to Forms
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => void detailQuery.refetch()}
          >
            Retry
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <ReactFlowProvider>
      <WorkflowEditorInner
        key={detailQuery.data.id}
        detail={detailQuery.data}
        activeOffices={officesQuery.data ?? []}
        officesLoaded={officesQuery.isSuccess}
      />
    </ReactFlowProvider>
  )
}

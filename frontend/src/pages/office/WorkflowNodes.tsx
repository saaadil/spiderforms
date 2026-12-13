import {
  Handle,
  Position,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react"
import {
  AlertTriangle,
  Building2,
  Flag,
  GraduationCap,
  Play,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { cn } from "cn"
import type { WorkflowFlowNode } from "@/pages/office/workflowGraph"

export function StartWorkflowNode({ selected }: NodeProps<WorkflowFlowNode>) {
  return (
    <div
      className={cn(
        "min-w-[160px] rounded-lg border-2 border-emerald-500/50 bg-emerald-500/10 px-3 py-2.5 text-foreground shadow-sm",
        selected && "ring-2 ring-emerald-500"
      )}
    >
      <div className="flex items-center gap-2">
        <Play className="size-4 text-emerald-600 dark:text-emerald-400" />
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
            Start
          </p>
          <p className="text-[11px] text-muted-foreground">
            Student Submission
          </p>
        </div>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!size-3 !border-2 !border-background !bg-emerald-600"
      />
    </div>
  )
}

export function OfficeWorkflowNode({
  data,
  selected,
}: NodeProps<WorkflowFlowNode>) {
  const title =
    data.officeName ??
    (data.officeId !== null
      ? `Inactive Office #${data.officeId}`
      : "Unassigned Office")

  const typeLabel =
    data.officeType === "DEPARTMENT"
      ? "Department"
      : data.officeType === "ADMIN_OFFICE"
        ? "Admin Office"
        : null

  return (
    <div
      className={cn(
        "min-w-[210px] max-w-[260px] rounded-lg border bg-card px-3.5 py-2.5 text-card-foreground shadow-sm",
        selected && "ring-2 ring-primary",
        data.hasError && "border-destructive ring-1 ring-destructive/50",
        data.hasInactiveOffice &&
          !data.hasError &&
          "border-amber-500/60 bg-amber-500/5"
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-3 !border-2 !border-background !bg-primary"
      />
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Building2 className="size-4 shrink-0 text-primary" />
            <p className="truncate text-sm font-medium">{title}</p>
          </div>
          {data.hasError || data.hasInactiveOffice ? (
            <AlertTriangle
              className="size-4 shrink-0 text-destructive"
              aria-label="Stage has validation issue"
            />
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {typeLabel ? (
            <Badge variant="secondary" className="text-[10px]">
              {typeLabel}
            </Badge>
          ) : null}
          {data.hasInactiveOffice ? (
            <Badge
              variant="outline"
              className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
            >
              Inactive Office #{data.officeId}
            </Badge>
          ) : null}
        </div>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!size-3 !border-2 !border-background !bg-primary"
      />
    </div>
  )
}

export function StudentDepartmentWorkflowNode({
  data,
  selected,
}: NodeProps<WorkflowFlowNode>) {
  return (
    <div
      className={cn(
        "min-w-[220px] max-w-[260px] rounded-lg border-2 border-violet-500/40 bg-violet-500/10 px-3.5 py-2.5 text-foreground shadow-sm",
        selected && "ring-2 ring-violet-500",
        data.hasError && "border-destructive ring-1 ring-destructive/50"
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-3 !border-2 !border-background !bg-violet-600"
      />
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <GraduationCap className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
            <p className="truncate text-sm font-medium">
              Student&apos;s Department
            </p>
          </div>
          {data.hasError ? (
            <AlertTriangle
              className="size-4 shrink-0 text-destructive"
              aria-label="Stage has validation issue"
            />
          ) : null}
        </div>

        <Badge
          variant="outline"
          className="border-violet-500/40 bg-violet-500/10 text-[10px] text-violet-700 dark:text-violet-300"
        >
          Dynamic · Student Dept
        </Badge>
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!size-3 !border-2 !border-background !bg-violet-600"
      />
    </div>
  )
}

export function EndWorkflowNode({ selected }: NodeProps<WorkflowFlowNode>) {
  return (
    <div
      className={cn(
        "min-w-[160px] rounded-lg border-2 border-indigo-500/50 bg-indigo-500/10 px-3 py-2.5 text-foreground shadow-sm",
        selected && "ring-2 ring-indigo-500"
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!size-3 !border-2 !border-background !bg-indigo-600"
      />
      <div className="flex items-center gap-2">
        <Flag className="size-4 text-indigo-600 dark:text-indigo-400" />
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
            End
          </p>
          <p className="text-[11px] text-muted-foreground">Final Approval</p>
        </div>
      </div>
    </div>
  )
}

export const workflowNodeTypes: NodeTypes = {
  START: StartWorkflowNode,
  OFFICE: OfficeWorkflowNode,
  STUDENT_DEPARTMENT: StudentDepartmentWorkflowNode,
  END: EndWorkflowNode,
}

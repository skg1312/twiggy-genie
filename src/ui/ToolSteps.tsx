import { toolDetail, toolLabel } from "../lib/format";
import type { ToolStep } from "../lib/chat-events";

function StepList({ steps }: { steps: ToolStep[] }) {
  return (
    <ul className="steps">
      {steps.map((s) => {
        const detail = toolDetail(s.name, s.input);
        return (
          <li key={s.id} className={`step step-${s.status}`}>
            <span className="step-mark" aria-hidden="true" />
            <span className="step-label">{toolLabel(s.name, s.status, s.errorCode)}</span>
            {detail && <span className="step-detail">{detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** What Genie did for this message. Open while it works, tucked away once it has answered. */
export function ToolSteps({ steps, working }: { steps: ToolStep[]; working: boolean }) {
  if (steps.length === 0) return null;
  if (working) return <StepList steps={steps} />;
  return (
    <details className="trace">
      <summary>What Genie did ({steps.length} {steps.length === 1 ? "step" : "steps"})</summary>
      <StepList steps={steps} />
    </details>
  );
}

// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { useEffect, useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PriorityBadge, RunStatusBadge, StatusBadge, toneFor } from "./Badge.js";
import { EmptyState, ErrorState, Modal, OfflineBanner, ToastProvider, useToast } from "./feedback.js";
import { Button } from "./forms.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ui feedback + badges (#68)", () => {
  it("closes only the top dialog when an editor is opened above a drawer", async () => {
    function Nested() {
      const [drawer, setDrawer] = useState(true);
      const [editor, setEditor] = useState(false);
      return (
        <Modal open={drawer} title="Task drawer" variant="drawer" onClose={() => setDrawer(false)}>
          <button onClick={() => setEditor(true)}>Delegate</button>
          <Modal open={editor} title="Create child" onClose={() => setEditor(false)}>
            <input aria-label="Child title" />
          </Modal>
        </Modal>
      );
    }
    render(<Nested />);
    const trigger = screen.getByRole("button", { name: "Delegate" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Create child" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Task drawer" })).toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps field focus across state updates and restores the dialog trigger on Escape", async () => {
    function FormDialog() {
      const [open, setOpen] = useState(false);
      const [value, setValue] = useState("");
      return (
        <>
          <button onClick={() => setOpen(true)}>Open editor</button>
          <Modal open={open} title="Editor" onClose={() => setOpen(false)}>
            <input aria-label="Name" value={value} onChange={(event) => setValue(event.target.value)} />
          </Modal>
        </>
      );
    }
    render(<FormDialog />);
    const trigger = screen.getByRole("button", { name: "Open editor" });
    await userEvent.click(trigger);
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "design reviews");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("design reviews");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("toneFor maps the full domain vocabulary to semantic tones", () => {
    expect(toneFor.taskStatus("done")).toBe("success");
    expect(toneFor.taskStatus("blocked")).toBe("danger");
    expect(toneFor.taskStatus("review")).toBe("warning");
    expect(toneFor.taskStatus("cancelled")).toBe("danger");
    expect(toneFor.runStatus("awaiting_input")).toBe("warning");
    expect(toneFor.runStatus("cancelled")).toBe("danger");
    expect(toneFor.priority("p0")).toBe("danger");
    expect(toneFor.priority("p2")).toBe("accent");
    expect(toneFor.presence("online")).toBe("success");
    expect(toneFor.approval("needs_more_info")).toBe("warning");
    expect(toneFor.approval("expired")).toBe("neutral");
    // unknown -> neutral fallback (never crashes)
    expect(toneFor.taskStatus("brand_new_status")).toBe("neutral");
  });

  it("StatusBadge humanizes and tones the value; PriorityBadge upcases; RunStatusBadge keeps distinct class", () => {
    const { rerender } = render(<StatusBadge status="awaiting_approval" />);
    const taskBadge = screen.getByText("awaiting approval").closest(".ui-badge");
    expect(taskBadge).toHaveClass("ui-badge--warning", "ui-badge--status");
    rerender(<PriorityBadge priority="p0" />);
    expect(screen.getByText("P0").closest(".ui-badge")).toHaveClass("ui-badge--danger");
    rerender(<RunStatusBadge status="completed" />);
    const runBadge = screen.getByText("completed").closest(".ui-badge");
    expect(runBadge).toHaveClass("ui-badge--success", "ui-badge--run-status");
    expect(runBadge).not.toHaveClass("ui-badge--status");
  });

  it("EmptyState (status) and ErrorState (alert) render their content", () => {
    const { rerender } = render(<EmptyState title="No tasks yet" description="Create one" />);
    expect(screen.getByRole("status")).toHaveTextContent("No tasks yet");
    rerender(<ErrorState title="Failed to load" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load");
  });

  it("OfflineBanner shows queued command count", () => {
    render(<OfflineBanner queuedCount={2} />);
    expect(screen.getByRole("status")).toHaveTextContent("2 changes queued");
  });

  it("Modal renders when open, traps via dialog role, and closes on Escape + close button", async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open={false} onClose={onClose} title="Confirm">
        body
      </Modal>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    rerender(
      <Modal open onClose={onClose} title="Confirm" footer={<Button>OK</Button>}>
        body
      </Modal>,
    );
    expect(screen.getByRole("dialog", { name: "Confirm" })).toHaveAttribute("aria-modal", "true");
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("ToastProvider auto-dismisses non-danger toasts but keeps danger toasts sticky", () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <ToastPusher tone="success" message="Saved" />
        <ToastPusher tone="danger" message="Failed" />
      </ToastProvider>,
    );
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
    act(() => vi.advanceTimersByTime(4000));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
  });

  it("keeps each toast's original dismissal deadline when another arrives", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <ToastProvider>
        <ToastPusher key="first" tone="success" message="First saved" />
        {null}
      </ToastProvider>,
    );
    act(() => vi.advanceTimersByTime(2000));
    rerender(
      <ToastProvider>
        <ToastPusher key="first" tone="success" message="First saved" />
        <ToastPusher key="second" tone="success" message="Second saved" />
      </ToastProvider>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(screen.getByRole("region", { name: "Notifications" })).not.toHaveAttribute("aria-live");
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByText("First saved")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Second saved");
  });
});

function ToastPusher({ tone, message }: { tone: "success" | "danger"; message: string }): null {
  const toast = useToast();
  useEffect(() => {
    toast.push({ tone, message });
  }, [message, toast, tone]);
  return null;
}

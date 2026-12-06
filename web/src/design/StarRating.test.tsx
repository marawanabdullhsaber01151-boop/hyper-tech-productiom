import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StarRating, StarsView } from "./StarRating";

afterEach(cleanup);

describe("StarsView", () => {
  it("بيعرض صورة بنص بديل وبيضيء عدد النجوم المقرّب", () => {
    const { container } = render(<StarsView value={3.6} label="4 من 5" />);
    expect(screen.getByRole("img", { name: "4 من 5" })).toBeTruthy();
    expect(container.querySelectorAll(".is-on").length).toBe(4);
  });
});

describe("StarRating", () => {
  const label = (n: number) => `${n} نجوم`;
  it("مجموعة radio: الاختيار بالضغط وaria-checked", () => {
    const onChange = vi.fn();
    render(<StarRating value={2} onChange={onChange} label="التقييم" starLabel={label} />);
    expect(screen.getByRole("radiogroup", { name: "التقييم" })).toBeTruthy();
    expect(screen.getAllByRole("radio").length).toBe(5);
    expect(screen.getByRole("radio", { name: "2 نجوم" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "4 نجوم" }));
    expect(onChange).toHaveBeenCalledWith(4);
  });
  it("الأسهم بتحرّك الاختيار وماتتعداش 1 و5", () => {
    const onChange = vi.fn();
    render(<StarRating value={5} onChange={onChange} label="التقييم" starLabel={label} />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "5 نجوم" }), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(5);
    fireEvent.keyDown(screen.getByRole("radio", { name: "5 نجوم" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(4);
  });
  it("فيه نجمة واحدة بس في ترتيب التاب (roving tabindex)", () => {
    render(<StarRating value={0} onChange={() => undefined} label="التقييم" starLabel={label} />);
    expect(screen.getAllByRole("radio").filter((b) => b.getAttribute("tabindex") === "0").length).toBe(1);
  });
});

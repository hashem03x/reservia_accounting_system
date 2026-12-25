import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import BoqClashDialog from "./boq-clash-dialog";

// DE-CR-CAT-01 Rev 03, B-17: for each pair the user picks; nothing is preselected.
const pairs = [
  { section: "lights", manual: [{ _id: "m1", component: "Solar light" }, { _id: "m2", component: "Crane hire" }], generated: [{ component: "Solar light 100 W" }, { component: "Light pole" }] },
];
afterEach(() => cleanup());

function open() {
  const onResolve = vi.fn();
  render(
    <MantineProvider>
      <LanguageProvider>
        <BoqClashDialog pairs={pairs} onResolve={onResolve} onCancel={vi.fn()} />
      </LanguageProvider>
    </MantineProvider>
  );
  return onResolve;
}
const confirm = () => screen.getByTestId("clash-confirm") as HTMLButtonElement;
const pair = (id: string) => within(screen.getByTestId(`clash-${id}`));

describe("manual and generated line clashes", () => {
  it("waits for a choice on every matched pair, and only on those", () => {
    const onResolve = open();
    expect(confirm().disabled).toBe(true);
    expect(screen.getByTestId("clash-left").textContent).toBe("Choose for each pair: 1 left");
    for (const radio of pair("m1").getAllByRole("radio")) expect((radio as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText("Both are counted in the cost")).toBeNull();

    fireEvent.click(pair("m1").getByRole("radio", { name: "Keep both" }));
    expect(screen.getByText("Both are counted in the cost")).toBeTruthy();
    expect(screen.queryByTestId("clash-left")).toBeNull();
    fireEvent.click(confirm());
    expect(onResolve).toHaveBeenCalledWith([{ manualLineId: "m1", component: "Solar light 100 W", decision: "both" }]);
  });

  it("a match chosen later asks for its own decision", async () => {
    open();
    fireEvent.click(pair("m1").getByRole("radio", { name: "Use generated" }));
    fireEvent.click(pair("m2").getByRole("textbox"));
    // m2 is the second Select; both dropdowns list the same generated lines.
    fireEvent.click((await screen.findAllByRole("option", { name: "Light pole", hidden: true }))[1]);
    expect(confirm().disabled).toBe(true);
    expect(screen.getByTestId("clash-left").textContent).toBe("Choose for each pair: 1 left");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import CreateProjectModal from "./create-project-modal";
import { CommercialProject } from "@/types/commercial";

// DE-CR-CAT-01 Rev 03, B-01 to B-04: category first, two ways to start, the size in the category's unit.
const requestMock = vi.fn();
let serverError: string | null = null;
vi.mock("@/hooks/useDataHandler", () => ({ default: () => ({ privateRequest: requestMock, loading: false, setLoading: vi.fn(), error: serverError, setError: vi.fn() }) }));
vi.mock("@/context/UserContext", () => ({ useUser: () => ({ user: { _id: "u1", name: "Dana" } }) }));
vi.mock("../../_shared/CustomerPicker", () => ({
  default: ({ onChange }: { onChange: (c: unknown) => void }) => (
    <button type="button" data-testid="pick-customer" onClick={() => onChange({ _id: "c1", name: "Factory" })}>
      customer
    </button>
  ),
}));

beforeEach(() => {
  serverError = null;
  requestMock.mockReset();
  requestMock.mockImplementation((cfg: { url: string; method?: string }) =>
    Promise.resolve(cfg.method === "POST" ? { data: { project: { _id: "new1" } } } : { data: cfg.url.endsWith("form-options") ? { regionDetails: [] } : [] })
  );
});
afterEach(() => cleanup());

function renderModal(project?: CommercialProject) {
  render(
    <MemoryRouter>
      <MantineProvider>
        <LanguageProvider>
          <CreateProjectModal opened onClose={vi.fn()} project={project} />
        </LanguageProvider>
      </MantineProvider>
    </MemoryRouter>
  );
}
async function pick(testId: string, option: string) {
  fireEvent.click(screen.getByTestId(testId));
  fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
}
const posted = () => requestMock.mock.calls.find(([c]) => c.method === "POST");

describe("New project by category", () => {
  it("asks for the category before offering to start", () => {
    renderModal();
    expect(screen.queryByTestId("project-one-line-scope")).toBeNull();
    fireEvent.click(screen.getByTestId("start-basics"));
    expect(screen.getByText("Choose a category.")).toBeTruthy();
    expect(screen.queryByTestId("project-one-line-scope")).toBeNull();
  });

  it.each([
    ["On-Grid C&I", "project-estimated-kwp", /kWp/],
    ["Solar Lighting", "project-estimated-size", /number of lights/i],
    ["Solar Water Heating", "project-estimated-size", /litres per day/i],
  ])("%s: the size field follows the category", async (category, testId, label) => {
    renderModal();
    await pick("project-category", category);
    fireEvent.click(screen.getByTestId("start-engineering"));
    const field = screen.getByTestId(testId);
    expect(document.querySelector(`label[for="${field.id}"]`)?.textContent).toMatch(label);
    if (category !== "On-Grid C&I") {
      expect(screen.queryByTestId("project-estimated-kwp")).toBeNull();
      expect(document.body.textContent).not.toMatch(/kWp/);
    }
  });

  it("basics: needs the one-line scope and region, not the size, and posts startMode basic", async () => {
    renderModal();
    await pick("project-category", "Solar Lighting");
    fireEvent.click(screen.getByTestId("start-basics"));
    fireEvent.click(screen.getByTestId("pick-customer"));
    fireEvent.change(screen.getByRole("textbox", { name: /Project Name/ }), { target: { value: "Yard" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    expect(screen.getByText("Say in one line what the client wants.")).toBeTruthy();
    expect(screen.getByText(/Region is required/)).toBeTruthy();
    expect(posted()).toBeUndefined();

    fireEvent.change(screen.getByTestId("project-one-line-scope"), { target: { value: "47 yard lights" } });
    fireEvent.click(screen.getByTestId("project-region"));
    fireEvent.click(await screen.findByRole("option", { name: "Sharqia - Ismailia", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    await waitFor(() => expect(posted()).toBeTruthy());
    const body = posted()![0].data;
    expect(body).toMatchObject({ startMode: "basic", category: "Solar Lighting", estimatedSize: null, oneLineScope: "47 yard lights", owner: "u1", region: "Sharqia - Ismailia", customer: "c1" });
    expect(body.crmLead.estimatedKwp).toBeUndefined();
  });

  it("basics: says who needs channel and source, and shows the server's refusal beside them", async () => {
    serverError = '"Factory" is a new customer in the CRM - choose both how they reached us (the channel) and where they came from (the source).';
    renderModal();
    await pick("project-category", "Solar Lighting");
    fireEvent.click(screen.getByTestId("start-basics"));
    expect(screen.getAllByText("Needed for a customer who is not in the CRM yet")).toHaveLength(2);
    expect(screen.getByTestId("project-crm-lead").contains(screen.getByTestId("project-crm-error"))).toBe(true);
    expect(screen.getAllByText(serverError)).toHaveLength(1);
  });

  it.each([["On-Grid C&I", true], ["Solar Lighting", false], ["Solar Water Heating", false]])("%s: tariff band and voltage level are asked only for PV", async (category, shown) => {
    renderModal();
    await pick("project-category", category as string);
    fireEvent.click(screen.getByTestId("start-engineering"));
    expect(!!screen.queryByRole("textbox", { name: /Tariff band/ })).toBe(shown);
    expect(!!screen.queryByRole("textbox", { name: /Voltage level/ })).toBe(shown);
  });

  it("editing a lighting project keeps a stored tariff band visible and saves it unchanged", async () => {
    renderModal({ _id: "p1", name: "Yard", customer: { _id: "c1", name: "Factory" }, country: "Egypt", region: "Sharqia - Ismailia", category: "Solar Lighting", tariffBand: "Band 4" } as unknown as CommercialProject);
    expect((screen.getByRole("textbox", { name: /Tariff band/ }) as HTMLInputElement).value).toBe("Band 4");
    expect(screen.queryByRole("textbox", { name: /Voltage level/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(requestMock.mock.calls.some(([c]) => c.method === "PATCH")).toBe(true));
    expect(requestMock.mock.calls.find(([c]) => c.method === "PATCH")![0].data.tariffBand).toBe("Band 4");
  });

  it("engineering start: the number of lights is required and whole", async () => {
    renderModal();
    await pick("project-category", "Solar Lighting");
    fireEvent.click(screen.getByTestId("start-engineering"));
    fireEvent.click(screen.getByRole("button", { name: "Create Project" }));
    expect(screen.getByText(/Approx\. number of lights is required/)).toBeTruthy();
    expect(posted()).toBeUndefined();
  });
});

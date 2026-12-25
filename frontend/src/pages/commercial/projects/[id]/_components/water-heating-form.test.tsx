import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import WaterHeatingForm from "./water-heating-form";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// DE-CR-CAT-01 section 4: the form sends inputs and shows the server's answer. Only the network, the
// role and the clash dialog are mocked.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));
vi.mock("../../../_shared/usePricingAccess", () => ({ default: () => ({ canSeeCosts: true }) }));
vi.mock("./boq-clash-dialog", () => ({
  default: ({ onResolve }: { onResolve: (d: unknown[]) => void }) => (
    <button onClick={() => onResolve([{ manualLineId: "m1", component: "Plumber and helper", decision: "manual" }])}>resolve clash</button>
  ),
}));

const project = { _id: "p1", category: "Solar Water Heating", currency: "EGP" } as unknown as CommercialProject;
const revision = (engineeringInput: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ _id: "r1", engineeringInput, engineeringMode: "engineered", ...extra }) as unknown as CommercialRevision;

let errors: { field: string; message: string; completionOnly?: boolean }[] = [];
let pairs: unknown[] = [];
const PREVIEW = () => ({
  result: { systemType: "packaged", dailyLitres: 300, units: 1, solarFractionPct: 65.78, applied: { systemType: "packaged", buildingType: "Home", coldC: 20 } },
  warnings: [{ code: "SOLAR_FRACTION_BELOW_TARGET", message: "Solar fraction reached is 65.8%, below the 70% target.", needsReason: true }],
  errors,
  lines: [
    { component: "Plumber and helper", unit: "person-day", qty: 2, unitPrice: null },
    { component: "Solar collector", unit: "pc", qty: 0, unitPrice: null },
  ],
  om: null,
});

beforeEach(() => {
  errors = [];
  pairs = [];
  privateRequestMock.mockReset();
  privateRequestMock.mockImplementation(async (req: { url: string }) => {
    if (req.url === "commercial/materials") return { data: [] };
    if (req.url.endsWith("/preview")) return { data: PREVIEW() };
    if (req.url.endsWith("/clashes")) return { data: { pairs } };
    return { data: { _id: "r2" } };
  });
});
afterEach(cleanup);

const wrap = (props: Partial<React.ComponentProps<typeof WaterHeatingForm>> = {}) =>
  render(
    <MantineProvider>
      <LanguageProvider>
        <WaterHeatingForm project={project} revision={null} onSaved={() => {}} {...props} />
      </LanguageProvider>
    </MantineProvider>
  );
const calls = (test: (url: string, method?: string) => boolean) => privateRequestMock.mock.calls.map((c) => c[0]).filter((r) => test(r.url, r.method));
const saves = () => calls((url, method) => /revisions/.test(url) && !!method);
const previewed = () => waitFor(() => expect(screen.getByText("Solar fraction below target")).toBeTruthy());
const field = (label: string) => screen.queryByRole("textbox", { name: new RegExp(`^${label}`) });

describe("Solar water heating form", () => {
  it("shows packaged fields for a home and central fields for a hotel, with the meter-reading hint", async () => {
    wrap();
    await previewed();
    expect(field("People")).toBeTruthy();
    expect(field("Collectors to tank")).toBeNull();
    expect(screen.queryByText("Ask for meter readings or fuel bills.")).toBeNull();
    cleanup();
    wrap({ revision: revision({ buildingType: "Hotel", systemType: "central" }) });
    expect(field("Rooms")).toBeTruthy();
    expect(field("Collectors to tank")).toBeTruthy();
    expect(field("Tank room free space")).toBeTruthy();
    expect(screen.getByText("Ask for meter readings or fuel bills.")).toBeTruthy();
  });

  it("asks for litres per day only when the demand is measured", async () => {
    wrap({ revision: revision({ demandBasis: "measured" }) });
    expect(field("Measured litres per day")).toBeTruthy();
    expect(field("People")).toBeNull();
    expect(field("Occupancy")).toBeNull();
    expect(field("Litres per person")).toBeNull();
  });

  it("previews on the server and shows defaults, results, lines and Price needed", async () => {
    wrap();
    await previewed();
    expect((field("Cold water temperature") as HTMLInputElement).value).toBe("20");
    expect(screen.getByText("Plumber and helper")).toBeTruthy();
    expect(screen.queryByText("Solar collector")).toBeNull();
    expect(screen.getByText("Price needed")).toBeTruthy();
    expect(calls((url) => url.endsWith("/preview"))[0].data).toEqual({ engineeringInput: {} });
  });

  it("creates the revision with only what was entered and saves the warning reason", async () => {
    const onSaved = vi.fn();
    wrap({ onSaved });
    await previewed();
    fireEvent.change(field("People")!, { target: { value: "6" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Reason for proceeding/ }), { target: { value: "Client accepts" } });
    fireEvent.click(screen.getByRole("button", { name: "Calculate & Create Revision" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [create, reason] = saves();
    expect(create).toMatchObject({ url: "commercial/revisions/project/p1", method: "POST", data: { engineeringInput: { people: 6 }, requestId: "req-1" } });
    expect(reason).toMatchObject({ url: "commercial/revisions/r2/warnings/SOLAR_FRACTION_BELOW_TARGET", method: "PATCH", data: { reason: "Client accepts" } });
  });

  it("recalculates an engineered revision, and saves a second scope through its own endpoint", async () => {
    wrap({ revision: revision({ people: 6 }) });
    await previewed();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(saves()[0]).toMatchObject({ url: "commercial/revisions/r1", method: "PATCH" }));
    cleanup();
    privateRequestMock.mockClear();
    wrap({ revision: revision({}, { extraScopes: [{ key: "water_heating", engineeringInput: { people: 4 } }] }), scopeKey: "water_heating" });
    await previewed();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(saves()[0]).toMatchObject({ url: "commercial/revisions/r1/scopes/water_heating", method: "PUT", data: { engineeringInput: { people: 4 } } }));
  });

  it("asks which lines to keep before saving over manual lines", async () => {
    pairs = [{ section: "labour", manual: [], generated: [] }];
    wrap({ revision: revision({ people: 6 }, { engineeringMode: "basic", manualLines: [{}] }) });
    await previewed();
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    fireEvent.click(await screen.findByRole("button", { name: "resolve clash" }));
    await waitFor(() => expect(saves()[0]).toMatchObject({ url: "commercial/revisions/project/p1", method: "POST", data: { lineDecisions: [{ manualLineId: "m1", decision: "manual" }] } }));
  });

  it("does not save while the server reports an input that can not be calculated", async () => {
    errors = [{ field: "hotC", message: "A central system can not store water below 60°C (Legionella)." }];
    wrap();
    await previewed();
    fireEvent.click(screen.getByRole("button", { name: "Calculate & Create Revision" }));
    await waitFor(() => expect(screen.getAllByText(/Legionella/).length).toBeGreaterThanOrEqual(2));
    expect(saves()).toEqual([]);
  });

  it("shows the engine's messages and the reason label in Arabic", async () => {
    localStorage.setItem("language", JSON.stringify("ar-EG"));
    errors = [{ field: "freeRoofAreaM2", message: "Enter the free roof area.", completionOnly: true }];
    wrap();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "سبب المتابعة: نسبة الطاقة الشمسية أقل من المستهدف" })).toBeTruthy());
    expect(screen.getByText("نسبة الطاقة الشمسية المحققة 65.8% وهي أقل من المستهدف 70%.")).toBeTruthy();
    expect(screen.getAllByText("أدخل مساحة السطح المتاحة.").length).toBe(2); // field and box
    expect(screen.queryByText(/SOLAR_FRACTION|Enter the free roof area/)).toBeNull();
    localStorage.removeItem("language");
  });

  it("is read-only without preview or save", () => {
    wrap({ revision: revision({ people: 6 }), readOnly: true });
    expect(screen.queryByRole("button", { name: "Recalculate" })).toBeNull();
    expect((field("People") as HTMLInputElement).disabled).toBe(true);
    expect(calls((url) => url.endsWith("/preview"))).toEqual([]);
  });
});

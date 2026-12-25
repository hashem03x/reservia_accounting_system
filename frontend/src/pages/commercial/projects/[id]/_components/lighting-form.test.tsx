import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import LightingForm from "./lighting-form";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));
vi.mock("./boq-clash-dialog", () => ({
  default: ({ onResolve }: { onResolve: (d: unknown) => void }) => <button onClick={() => onResolve([{ manualLineId: "m1", component: "Pole", decision: "manual" }])}>resolve clashes</button>,
}));

const project = { _id: "p1", category: "Solar Lighting", currency: "EGP" } as unknown as CommercialProject;
const revision = (engineeringInput: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ _id: "r1", engineeringInput, boqLines: [], ...extra }) as unknown as CommercialRevision;

const LIGHT = { _id: "l1", key: "Brand | L200 | ", brand: "Brand", model: "L200", attrs: { lumens: 5600 } };
const PREVIEW = {
  result: {
    quantity: 30,
    avgLux: 8.96,
    powerAssumed: true,
    spareCapacity: { truckLights: 18, craneLights: 6 },
    foundationOptions: [
      { type: "precast", civilPersonDays: 12, supervisorPersonDays: 9, labourPersonDays: 39, crewTrips: 1, accommodationNights: 39 },
      { type: "cast", civilPersonDays: 24, supervisorPersonDays: 13, labourPersonDays: 55, crewTrips: 2, accommodationNights: 55 },
    ],
  },
  warnings: [{ code: "panel_below_needed", message: "132 Wp panel needed, 105 Wp fitted.", needsReason: true }],
  errors: [],
  lines: [{ templateCode: "LB-13", component: "Excavation", unit: "m³", qty: 16.92, unitPrice: null }],
  om: null,
};
let clashes: unknown[] = [];

const calls = (part: string) => privateRequestMock.mock.calls.map((c) => c[0]).filter((c) => c.url.includes(part));
const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>
  );
const save = () => fireEvent.click(screen.getByRole("button", { name: /Recalculate|Calculate & Create Revision/ }));
const saveCall = () => privateRequestMock.mock.calls.map((c) => c[0]).find((c) => c.url.startsWith("commercial/revisions/") && !c.url.includes("/warnings/"));

beforeEach(() => {
  clashes = [];
  privateRequestMock.mockReset();
  privateRequestMock.mockImplementation(async (req: { url: string; params?: { category?: string } }) => {
    if (req.url === "commercial/materials") return { data: req.params?.category === "Solar Light" ? [LIGHT] : [] };
    if (req.url.endsWith("/engineering/preview")) return { data: PREVIEW };
    if (req.url.endsWith("/engineering/clashes")) return { data: { pairs: clashes } };
    return { data: { _id: "r2" } };
  });
});
afterEach(cleanup);

describe("Solar lighting engineering form", () => {
  it("shows only the fields that apply", async () => {
    wrap(<LightingForm project={project} revision={null} onSaved={() => {}} />);
    expect(screen.getByLabelText("Length (m)")).toBeTruthy();
    expect(screen.queryByLabelText("Client quantity")).toBeNull();
    expect(screen.queryByLabelText("Area (m²)")).toBeNull();
    expect(screen.queryByLabelText("Service visits a year")).toBeNull();
    fireEvent.click(screen.getByLabelText("Offer O&M"));
    expect(screen.getByLabelText("Service visits a year")).toBeTruthy();
    cleanup();
    wrap(<LightingForm project={project} revision={revision({ areaType: "car_park", quantityBasis: "client" })} onSaved={() => {}} />);
    expect(screen.getByLabelText("Area (m²) (optional)")).toBeTruthy();
    expect(screen.queryByLabelText("Width to light (m) (optional)")).toBeNull();
    expect(screen.getByLabelText("Client quantity")).toBeTruthy();
  });

  it("previews the typed inputs and shows results, warnings and both foundation types", async () => {
    wrap(<LightingForm project={project} revision={null} onSaved={() => {}} />);
    fireEvent.change(screen.getByLabelText("Length (m)"), { target: { value: "1000" } });
    await waitFor(() => expect(screen.getByText("132 Wp panel needed, 105 Wp fitted.")).toBeTruthy(), { timeout: 3000 });
    expect(calls("/engineering/preview").slice(-1)[0].data.engineeringInput).toEqual({ lengthM: 1000 });
    expect(screen.getByText("8.96")).toBeTruthy();
    expect(screen.getByText("power assumed")).toBeTruthy();
    expect(screen.getByText("6 more light(s) fit the crane days.")).toBeTruthy();
    expect(screen.getByTestId("lighting-foundation-options")).toBeTruthy();
    expect(screen.getByText("Price needed")).toBeTruthy();
  });

  it("creates the first revision, then stores the warning reason on it", async () => {
    const onSaved = vi.fn();
    wrap(<LightingForm project={project} revision={null} onSaved={onSaved} />);
    const reason = await screen.findByLabelText("Reason for the approver", {}, { timeout: 3000 });
    fireEvent.change(reason, { target: { value: "Client accepts one night" } });
    save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveCall()).toMatchObject({ url: "commercial/revisions/project/p1", method: "POST", data: { requestId: "req-1" } });
    expect(calls("/warnings/")[0]).toMatchObject({ url: "commercial/revisions/r2/warnings/panel_below_needed", data: { reason: "Client accepts one night", scopeKey: "main" } });
    expect(calls("/clashes")).toHaveLength(0);
  });

  it("asks about clashes before saving over manual lines and sends the decisions", async () => {
    clashes = [{ section: "poles", manual: [], generated: [] }];
    const onSaved = vi.fn();
    wrap(<LightingForm project={project} revision={revision({ lengthM: 10 }, { manualLines: [{ _id: "m1" }] })} onSaved={onSaved} />);
    save();
    fireEvent.click(await screen.findByText("resolve clashes"));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveCall()).toMatchObject({ url: "commercial/revisions/project/p1", data: { lineDecisions: [{ manualLineId: "m1", component: "Pole", decision: "manual" }] } });
  });

  it.each([
    ["basic", "commercial/revisions/project/p1", "POST"],
    ["engineered", "commercial/revisions/r1", "PATCH"],
  ])("saving over a %s revision", async (engineeringMode, url, method) => {
    const onSaved = vi.fn();
    wrap(<LightingForm project={project} revision={revision({ lengthM: 10 }, { engineeringMode })} onSaved={onSaved} />);
    save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveCall()).toMatchObject({ url, method, data: { engineeringInput: { lengthM: 10 } } });
  });

  it("saves a lighting scope of a PV project through the scope endpoint", async () => {
    const onSaved = vi.fn();
    wrap(<LightingForm project={project} revision={revision({ kWp: 80 }, { extraScopes: [{ key: "lighting", engineeringInput: { lengthM: 50 } }] })} scopeKey="lighting" onSaved={onSaved} />);
    save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(saveCall()).toMatchObject({ url: "commercial/revisions/r1/scopes/lighting", method: "PUT", data: { engineeringInput: { lengthM: 50 } } });
  });

  it("shows engine errors and warnings in Arabic, with no code or English left", async () => {
    localStorage.setItem("language", JSON.stringify("ar-EG"));
    PREVIEW.errors.push({ field: "lengthM", message: "Enter the length." } as never);
    wrap(<LightingForm project={project} revision={null} onSaved={() => {}} />);
    await waitFor(() => expect(screen.getByText("أدخل الطول برقم أكبر من صفر.")).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText("قدرة اللوح المطلوبة أكبر من المركبة.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Enter the length|Wp panel needed|panel_below_needed/);
    PREVIEW.errors.pop();
    localStorage.clear();
  });

  it("is read only: no save button, no preview", () => {
    wrap(<LightingForm project={project} revision={revision({ lengthM: 10 })} readOnly onSaved={() => {}} />);
    expect(screen.queryByRole("button", { name: "Recalculate" })).toBeNull();
    expect((screen.getByLabelText("Length (m)") as HTMLInputElement).closest("fieldset")!.disabled).toBe(true);
    expect(calls("/engineering/preview")).toHaveLength(0);
  });
});

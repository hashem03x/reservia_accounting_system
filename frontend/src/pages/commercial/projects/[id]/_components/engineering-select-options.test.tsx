import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import OnGridForm from "./on-grid-form";
import PumpingForm from "./pumping-form";
import { CommercialProject, CommercialRevision } from "@/types/commercial";

// Engineering tab crash: "[@mantine/core] Duplicate options are not supported. Option with value
// "Jinko Solar 725 W" was provided more than once". The PV module / inverter Selects used the model
// text as the option value; two Price Book items shared it. Only the network seam is mocked: the
// real forms render the real Mantine Selects with the duplicate-model Price Book data.
const privateRequestMock = vi.fn();
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => privateRequestMock }));
vi.mock("../../../_shared/recalcNotice", () => ({ notifyRecalculated: vi.fn(), newRequestId: () => "req-1" }));

const MODEL = "Jinko Solar 725 W";
const mat = (o: Record<string, unknown>) => ({ _id: String(o.key), brand: "Jinko", spec: "", unit: "pcs", n1: 725, n2: null, attrs: {}, unitPrice: 1, currency: "EGP", status: "Available", missingSpecs: [], ...o });
const PV = [
  mat({ key: `Jinko | ${MODEL} | 725W`, model: MODEL, spec: "725W" }),
  mat({ key: `Jinko | ${MODEL} | `, model: MODEL }),
  // the same record returned twice must not produce a second option either
  mat({ key: `Jinko | ${MODEL} | `, model: MODEL }),
  mat({ key: "Longi | LR5-72 | 550W", brand: "Longi", model: "LR5-72", n1: 550 }),
];
const INV = [
  mat({ key: "Huawei | SUN2000-100KTL | 100", brand: "Huawei", model: "SUN2000-100KTL", n1: 100 }),
  mat({ key: "Huawei | SUN2000-100KTL | M1", brand: "Huawei", model: "SUN2000-100KTL", n1: 100, spec: "M1" }),
];
const DC = [mat({ key: "Elsewedy | 1x6 | ", brand: "Elsewedy", model: "1x6" }), mat({ key: "Elsewedy | 1x4 | ", brand: "Elsewedy", model: "1x4" })];

const project = { _id: "p1", category: "On-Grid C&I", currency: "EGP" } as unknown as CommercialProject;
const revision = (engineeringInput: Record<string, unknown>, boqLines: { component: string; materialItemKey: string | null }[] = []) =>
  ({ _id: "r1", engineeringInput, boqLines }) as unknown as CommercialRevision;

function serveMaterials() {
  privateRequestMock.mockImplementation(async (req: { url: string; params?: { category?: string }; method?: string; data?: unknown }) => {
    if (req.url === "commercial/materials") {
      const c = req.params?.category;
      return { data: c === "PV Modules" ? PV : c === "On-Grid Inverter" ? INV : c === "DC Cable" ? DC : [] };
    }
    return { data: {} };
  });
}

const wrap = (ui: React.ReactNode) =>
  render(
    <MantineProvider>
      <LanguageProvider>{ui}</LanguageProvider>
    </MantineProvider>
  );
const materialsLoaded = () => waitFor(() => expect(privateRequestMock.mock.calls.filter((c) => c[0].url === "commercial/materials").length).toBeGreaterThanOrEqual(3));
const sentInput = () => {
  const call = privateRequestMock.mock.calls.find((c) => c[0].method === "PATCH" || c[0].method === "POST");
  return (call?.[0].data as { engineeringInput: Record<string, unknown> }).engineeringInput;
};

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  privateRequestMock.mockReset();
  serveMaterials();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  consoleError.mockRestore();
});

describe("Engineering tab Selects with Price Book items sharing a model", () => {
  it("renders the On-Grid form (PV module, inverter, DC brand Selects) without the duplicate-option crash", async () => {
    wrap(<OnGridForm project={project} revision={null} onSaved={() => {}} />);
    await materialsLoaded();
    expect(screen.getByText("On-Grid Design Inputs")).toBeTruthy();
    expect(consoleError.mock.calls.some((c) => String(c[0]).includes("Duplicate options"))).toBe(false);
  });

  it("an existing revision keeps the exact item its last calculation used, and sends its key", async () => {
    const used = `Jinko | ${MODEL} | `;
    wrap(<OnGridForm project={project} revision={revision({ kWp: 80, pvModuleModel: MODEL }, [{ component: "PV Modules", materialItemKey: used }])} onSaved={() => {}} />);
    await materialsLoaded();
    // both items share label "Jinko Jinko Solar 725 W (725W)", so each carries its key
    await waitFor(() => expect(screen.getByDisplayValue(`Jinko ${MODEL} (725W) [${used}]`)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sentInput()).toBeTruthy());
    expect(sentInput().pvModuleModel).toBe(MODEL);
    expect(sentInput().pvModuleKey).toBe(used);
  });

  it("an unambiguous saved model sends exactly what it sent before (no key)", async () => {
    wrap(<OnGridForm project={project} revision={revision({ kWp: 80, pvModuleModel: "LR5-72", inverterModel: "" })} onSaved={() => {}} />);
    await materialsLoaded();
    await waitFor(() => expect(screen.getByDisplayValue("Longi LR5-72 (550W)")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sentInput()).toBeTruthy());
    expect(sentInput().pvModuleModel).toBe("LR5-72");
    expect(sentInput().pvModuleKey).toBeUndefined();
    expect(sentInput().inverterKey).toBeUndefined();
  });

  it("a saved module no longer in the Price Book stays shown and is sent unchanged", async () => {
    wrap(<OnGridForm project={project} revision={revision({ kWp: 80, pvModuleModel: "Retired 600" })} onSaved={() => {}} />);
    await materialsLoaded();
    await waitFor(() => expect(screen.getByDisplayValue("Retired 600 (saved selection)")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sentInput()).toBeTruthy());
    expect(sentInput().pvModuleModel).toBe("Retired 600");
    expect(sentInput().pvModuleKey).toBeUndefined();
  });

  it("a forced inverter whose model is shared keeps the item the BOQ used", async () => {
    const used = "Huawei | SUN2000-100KTL | M1";
    wrap(<OnGridForm project={project} revision={revision({ kWp: 80, pvModuleModel: "LR5-72", inverterModel: "SUN2000-100KTL" }, [{ component: "Solar Inverters", materialItemKey: used }])} onSaved={() => {}} />);
    await materialsLoaded();
    await waitFor(() => expect(screen.getByDisplayValue(`Huawei SUN2000-100KTL (100 kW) [${used}]`)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Recalculate" }));
    await waitFor(() => expect(sentInput()).toBeTruthy());
    expect(sentInput().inverterModel).toBe("SUN2000-100KTL");
    expect(sentInput().inverterKey).toBe(used);
  });

  it("renders the Pumping form's PV module Select without the crash", async () => {
    wrap(<PumpingForm project={{ ...project, category: "Agriculture Pumping" } as CommercialProject} revision={revision({ pvModuleModel: MODEL }, [{ component: "Solar PV Modules", materialItemKey: `Jinko | ${MODEL} | 725W` }])} onSaved={() => {}} />);
    await waitFor(() => expect(privateRequestMock.mock.calls.some((c) => c[0].url === "commercial/materials")).toBe(true));
    await waitFor(() => expect(screen.getByDisplayValue(`Jinko ${MODEL} (725W) [Jinko | ${MODEL} | 725W]`)).toBeTruthy());
    expect(consoleError.mock.calls.some((c) => String(c[0]).includes("Duplicate options"))).toBe(false);
  });
});

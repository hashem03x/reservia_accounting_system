import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MantineProvider } from "@mantine/core";
import LanguageProvider from "@/context/LanguageContext";
import CreateProjectModal from "./create-project-modal";
import { CommercialProject, EGYPT_REGIONS } from "@/types/commercial";

// Region Management (18 Dec 2026) - the project form's region / area selector. The network seam
// (useDataHandler's privateRequest) is mocked; the server re-validates everything
// (backend regionManagement.test.js).
const requestMock = vi.fn();
vi.mock("@/hooks/useDataHandler", () => ({ default: () => ({ privateRequest: requestMock, loading: false, setLoading: vi.fn(), error: null, setError: vi.fn() }) }));
vi.mock("../../_shared/CustomerPicker", () => ({ default: () => null }));

const regionDetails = [
  { region: "Sharqia - Ismailia", transportBasis: "distance", bands: ["Near"], areas: [{ name: "Zagazig", distanceKm: 85, band: "Near" }, { name: "Ismailia", distanceKm: 130, band: "Near" }] },
  { region: "Giza", transportBasis: "cairo", bands: ["Cairo"], areas: [{ name: "6th of October", distanceKm: 35, band: "Cairo" }, { name: "Sheikh Zayed", distanceKm: 30, band: "Cairo" }] },
  { region: "South Sinai", transportBasis: "distance", bands: ["Far"], areas: [{ name: "Sharm El Sheikh", distanceKm: 500, band: "Far" }, { name: "Dahab", distanceKm: 590, band: "Far" }] },
];
const project = {
  _id: "p1",
  name: "Villa",
  customer: { _id: "c1", name: "Customer" },
  country: "Egypt",
  region: "Sharqia - Ismailia",
  area: "Ismailia",
  category: "Residential",
  scope: "Supply & Installation",
  currentRevision: "rev1",
} as unknown as CommercialProject;

function renderModal(p: CommercialProject | null = project) {
  render(
    <MemoryRouter>
      <MantineProvider>
        <LanguageProvider>
          <CreateProjectModal opened onClose={vi.fn()} project={p} />
        </LanguageProvider>
      </MantineProvider>
    </MemoryRouter>,
  );
}
// Searchable selects filter by the text shown, so type the option first (as a user would).
async function pick(testId: string, option: string) {
  fireEvent.click(screen.getByTestId(testId));
  fireEvent.change(screen.getByTestId(testId), { target: { value: option } });
  fireEvent.click(await screen.findByRole("option", { name: option, hidden: true }));
}

beforeEach(() => {
  requestMock.mockReset();
  requestMock.mockImplementation((cfg: { url: string; method?: string }) =>
    Promise.resolve({ data: cfg.url.endsWith("form-options") ? { regionDetails } : cfg.method === "PATCH" ? project : [] }),
  );
});
afterEach(() => cleanup());

describe("Project region and area", () => {
  it("lists all 16 regions, including the 8 added (Giza, South Sinai, ...)", () => {
    expect(EGYPT_REGIONS).toHaveLength(16);
    for (const r of ["Giza", "Cairo-Alexandria Desert Road", "Alexandria", "North Coast", "Suez", "Port Said - Damietta", "Red Sea", "South Sinai"]) expect(EGYPT_REGIONS).toContain(r);
  });

  it("shows the area's distance band, and an area change warns of repricing and sends the area and the reason", async () => {
    renderModal();
    expect((await screen.findByTestId("project-distance-band")).textContent).toMatch(/Near \(130 km from Cairo\)/);
    expect(screen.queryByTestId("project-region-change-warning")).toBeNull();
    await pick("project-area", "Zagazig");
    expect(screen.getByTestId("project-distance-band").textContent).toMatch(/Near \(85 km/);
    expect(screen.getByTestId("project-region-change-warning")).toBeTruthy();
    fireEvent.change(screen.getByTestId("project-change-reason"), { target: { value: "Site moved" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(requestMock.mock.calls.some(([c]) => c.method === "PATCH")).toBe(true));
    const body = requestMock.mock.calls.find(([c]) => c.method === "PATCH")![0].data;
    expect(body).toMatchObject({ region: "Sharqia - Ismailia", area: "Zagazig", changeReason: "Site moved" });
  });

  it("a new region clears the old area and needs one of its own areas before saving (Dahab is under South Sinai)", async () => {
    renderModal();
    await screen.findByTestId("project-area");
    await pick("project-region", "South Sinai");
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(await screen.findByText(/Choose the area - its distance from Cairo decides the transport band/)).toBeTruthy();
    expect(requestMock.mock.calls.some(([c]) => c.method === "PATCH")).toBe(false);
    await pick("project-area", "Dahab");
    expect(screen.getByTestId("project-distance-band").textContent).toMatch(/Far \(590 km/);
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(requestMock.mock.calls.some(([c]) => c.method === "PATCH")).toBe(true));
    expect(requestMock.mock.calls.find(([c]) => c.method === "PATCH")![0].data).toMatchObject({ region: "South Sinai", area: "Dahab" });
  });

  it("6th of October and Sheikh Zayed (Giza) are priced on Cairo rates", async () => {
    renderModal();
    await screen.findByTestId("project-area");
    await pick("project-region", "Giza");
    await pick("project-area", "Sheikh Zayed");
    expect(screen.getByTestId("project-distance-band").textContent).toMatch(/Cairo rates/);
  });
});

// The Company field takes a new name as well as an existing one: typed text must survive leaving the
// field and reach the server, which finds or creates the company.
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContactFormModal from "./contact-form-modal";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/hooks/usePrivateRequest", () => ({ default: () => request }));
vi.mock("@/context/LanguageContext", () => ({
  useLanguage: () => ({ language: "en", translate: (en: string) => en, translations: { cancel: "Cancel" } }),
}));

const open = (contact?: object) =>
  render(
    <MantineProvider>
      <ContactFormModal opened close={() => {}} callback={() => {}} contact={contact as never} />
    </MantineProvider>
  );
const company = () => screen.getByPlaceholderText("Type to search or add a new company") as HTMLInputElement;
const saved = (method: string) => request.mock.calls.map(([c]) => c).find((c) => c.method === method)?.data;

describe("ContactFormModal company", () => {
  beforeEach(() => {
    request.mockReset();
    request.mockImplementation(({ url }: { url: string }) =>
      Promise.resolve({ data: url.endsWith("companies/search") ? [{ _id: "1", name: "Delta Solar" }] : [] })
    );
  });
  afterEach(cleanup);

  it("keeps a new company name after leaving the field and saves it", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Name (English)"), { target: { value: "Sara" } });
    fireEvent.focus(company());
    fireEvent.change(company(), { target: { value: "Nile Farms" } });
    fireEvent.blur(company());
    expect(company().value).toBe("Nile Farms");
    fireEvent.click(screen.getByText("Create Contact"));
    await waitFor(() => expect(saved("POST")?.companyName).toBe("Nile Farms"));
  });

  it("still offers and fills an existing company", async () => {
    open();
    fireEvent.focus(company());
    fireEvent.change(company(), { target: { value: "Delta" } });
    fireEvent.click(await screen.findByText("Delta Solar"));
    fireEvent.blur(company());
    expect(company().value).toBe("Delta Solar");
  });

  it("accepts an international mobile number, and refuses one without a country code", async () => {
    open();
    fireEvent.change(screen.getByLabelText("Name (English)"), { target: { value: "Sara" } });
    const mobile = screen.getByLabelText("Mobile / WhatsApp");
    fireEvent.change(mobile, { target: { value: "0501234567" } });
    fireEvent.blur(mobile);
    expect(screen.getByText(/Enter a valid mobile\/WhatsApp number/)).toBeTruthy();
    fireEvent.change(mobile, { target: { value: "+971501234567" } });
    fireEvent.blur(mobile);
    expect(screen.queryByText(/Enter a valid mobile\/WhatsApp number/)).toBeNull();
    fireEvent.click(screen.getByText("Create Contact"));
    await waitFor(() => expect(saved("POST")?.mobile).toBe("+971501234567"));
  });

  it("keeps the company when another field of an existing contact is edited", async () => {
    open({ _id: "c1", nameEn: "Sara", companyName: "Delta Solar", tags: [] });
    fireEvent.change(screen.getByLabelText("Job title"), { target: { value: "Buyer" } });
    fireEvent.click(screen.getByText("Save Changes"));
    await waitFor(() => expect(saved("PATCH")).toMatchObject({ jobTitle: "Buyer", companyName: "Delta Solar" }));
  });

  it("shows the saved company when editing, and clears it when emptied", async () => {
    open({ _id: "c1", nameEn: "Sara", companyName: "Delta Solar", tags: [] });
    expect(company().value).toBe("Delta Solar");
    fireEvent.focus(company());
    fireEvent.change(company(), { target: { value: "" } });
    fireEvent.blur(company());
    fireEvent.click(screen.getByText("Save Changes"));
    await waitFor(() => expect(saved("PATCH")).toMatchObject({ companyName: null }));
  });
});

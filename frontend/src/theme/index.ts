import { createTheme, CSSVariablesResolver, MantineColorsTuple } from "@mantine/core";
import tokens from "./tokens.json";

// Reservia design system - the Mantine half. Every value comes from ./tokens.json (the single source
// shared with tailwind.config.js), taken from the ERP dashboard, which is the master reference for
// every module (Portal, ERP, CRM, Deal Engine, HR, Website). See docs/design-system.md.
//
// Palette: index 6 of each tuple is the exact specified brand hex; the rest are graded tints/shades
// (Mantine reads index 6 for solid fills and the lighter indices for `variant="light"`).

const tuple = (c: string[]) => c as unknown as MantineColorsTuple;
const { palette } = tokens;

const theme = createTheme({
  primaryColor: "primary",
  primaryShade: 6,
  colors: {
    primary: tuple(palette.primary), // brand primary - deep navy #123B5D
    secondary: tuple(palette.secondary), // brand secondary / success - energy green #2E7D5B
    accent: tuple(palette.accent), // brand accent / warning - warm gold #D6A84F
    // Mantine's own `green`/`yellow`/`red` are redefined (not only added) on purpose: dozens of
    // existing status badges/alerts/buttons use color="green" (success), "yellow" (warning) and
    // "red" (error) - redefining the three names makes every one of them on-brand without touching
    // each file.
    green: tuple(palette.secondary),
    yellow: tuple(palette.accent),
    red: tuple(palette.danger),
    // `color="teal"` is the codebase's existing convention for primary call-to-action buttons
    // (mostly "Create X"); mapping it to the accent gold keeps those intentional: navy carries the
    // structure, gold marks the main actions.
    teal: tuple(palette.accent),
  },
  // A modest, enterprise radius (8px): not sharp, not pill-shaped.
  defaultRadius: "md",
  // Picks black or white text per filled color (the gold accent is too light for white text).
  autoContrast: true,
  // Base only - the Inter / Cairo switch happens via the dir-scoped --mantine-font-family overrides
  // in src/index.css (LanguageContext sets `dir` on <html>), which also reach portaled components.
  fontFamily: tokens.font.latin,
  fontFamilyMonospace: tokens.font.mono,
  // Enterprise type scale (comfortable for a full working day): body 14px, secondary 13px, small 12px.
  fontSizes: { xs: "12px", sm: "13px", md: "14px", lg: "16px", xl: "18px" },
  lineHeights: { xs: "1.4", sm: "1.45", md: "1.55", lg: "1.55", xl: "1.6" },
  headings: {
    fontFamily: tokens.font.latin,
    fontWeight: "600",
    sizes: {
      h1: { fontSize: "26px", lineHeight: "1.3", fontWeight: "700" },
      h2: { fontSize: "20px", lineHeight: "1.35" },
      h3: { fontSize: "17px", lineHeight: "1.4" },
      h4: { fontSize: "15px", lineHeight: "1.45" },
      h5: { fontSize: "14px", lineHeight: "1.5" },
      h6: { fontSize: "13px", lineHeight: "1.5" },
    },
  },
  // Soft, layered elevation - present but never heavy.
  shadows: {
    xs: "0 1px 2px rgba(16, 24, 40, 0.05)",
    sm: "0 1px 3px rgba(16, 24, 40, 0.08), 0 1px 2px rgba(16, 24, 40, 0.04)",
    md: "0 4px 12px -2px rgba(16, 24, 40, 0.10), 0 2px 4px -2px rgba(16, 24, 40, 0.06)",
    lg: "0 12px 24px -6px rgba(16, 24, 40, 0.14), 0 4px 8px -4px rgba(16, 24, 40, 0.06)",
    xl: "0 20px 40px -12px rgba(16, 24, 40, 0.22)",
  },
  other: { tokens },
  components: {
    Button: { defaultProps: { radius: "md" } },
    ActionIcon: { defaultProps: { radius: "md" } },
    // Badge keeps Mantine's pill shape (status chips read as pills everywhere) but in sentence case
    // and a calmer weight - the uppercase default shouts in dense tables.
    Badge: { styles: { root: { textTransform: "none", fontWeight: 600, letterSpacing: 0 } } },
    Table: {
      defaultProps: {
        verticalSpacing: "sm",
        horizontalSpacing: "md",
      },
      styles: { th: { fontSize: "12.5px", fontWeight: 600, color: "var(--rsv-text-secondary)", whiteSpace: "nowrap" } },
    },
    Card: { defaultProps: { radius: "md", withBorder: true, shadow: "xs" } },
    Paper: { defaultProps: { radius: "md" } },
    // Forms: label above the field, medium weight; helper and error text one step smaller.
    InputWrapper: {
      styles: {
        label: { fontWeight: 500, marginBottom: 4, color: "var(--rsv-text)" },
        description: { fontSize: "12px", marginBottom: 6 },
        error: { fontSize: "12px", marginTop: 4 },
      },
    },
    Input: { styles: { input: { transition: "border-color 120ms ease, box-shadow 120ms ease" } } },
    // Every dropdown: in a portal (never clipped by a modal, drawer, table or scroll container),
    // a soft shadow, a short subtle transition, a bounded height and a clear empty search result.
    Select: { defaultProps: { comboboxProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } }, maxDropdownHeight: 300, nothingFoundMessage: "No results · لا توجد نتائج" } },
    MultiSelect: { defaultProps: { comboboxProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } }, maxDropdownHeight: 300, nothingFoundMessage: "No results · لا توجد نتائج" } },
    Autocomplete: { defaultProps: { comboboxProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } }, maxDropdownHeight: 300 } },
    TagsInput: { defaultProps: { comboboxProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } }, maxDropdownHeight: 300 } },
    Combobox: { defaultProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } } },
    Popover: { defaultProps: { shadow: "md", radius: "md" } },
    Menu: { defaultProps: { shadow: "md", radius: "md", transitionProps: { transition: "pop", duration: 120 } } },
    Tooltip: { defaultProps: { openDelay: 250, transitionProps: { duration: 100 } }, styles: { tooltip: { fontSize: "12px" } } },
    // Calendars: a soft popover in a portal, today marked, a short transition.
    DatePickerInput: { defaultProps: { highlightToday: true, popoverProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } } } },
    DateInput: { defaultProps: { highlightToday: true, popoverProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } } } },
    MonthPickerInput: { defaultProps: { popoverProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } } } },
    DateTimePicker: { defaultProps: { highlightToday: true, popoverProps: { shadow: "md", transitionProps: { transition: "pop", duration: 120 } } } },
    DatePicker: { defaultProps: { highlightToday: true } },
    // Dialogs: a calm dimmed backdrop, a short scale-in, a clear title.
    Modal: {
      defaultProps: { overlayProps: { backgroundOpacity: 0.45, blur: 2 }, transitionProps: { transition: "pop", duration: 150 }, shadow: "xl" },
      styles: { title: { fontSize: "16px", fontWeight: 600 } },
    },
    Drawer: { defaultProps: { overlayProps: { backgroundOpacity: 0.4, blur: 2 } }, styles: { title: { fontSize: "16px", fontWeight: 600 } } },
    Notification: { defaultProps: { radius: "md", withBorder: true }, styles: { title: { fontWeight: 600 } } },
    Tabs: { styles: { tab: { fontWeight: 500 } } },
    Skeleton: { defaultProps: { radius: "sm" } },
    Pagination: { defaultProps: { radius: "md" } },
  },
});

/**
 * The platform's semantic CSS variables (--rsv-*), emitted by MantineProvider for both color schemes
 * from the same tokens. Every shared surface (app shell, cards, the HR module, Tailwind's semantic
 * colors) reads these, so light/dark switching is consistent everywhere with no hard-coded hex.
 */
const semantic = (s: Record<string, string>) => {
  const out: Record<string, string> = {};
  const name = (k: string) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  Object.entries(s).forEach(([k, v]) => (out[`--rsv-${name(k)}`] = v));
  return out;
};

export const cssVariablesResolver: CSSVariablesResolver = () => {
  const variables: Record<string, string> = {
    "--rsv-font-latin": tokens.font.latin,
    "--rsv-font-arabic": tokens.font.arabic,
    "--rsv-font-mono": tokens.font.mono,
    "--rsv-radius-sm": tokens.radius.sm,
    "--rsv-radius-md": tokens.radius.md,
    "--rsv-radius-lg": tokens.radius.lg,
    "--rsv-radius-pill": tokens.radius.pill,
    "--rsv-sidebar-width": `${tokens.layout.sidebarWidth}px`,
    "--rsv-sidebar-collapsed-width": `${tokens.layout.sidebarCollapsedWidth}px`,
    "--rsv-header-height": `${tokens.layout.headerHeight}px`,
    "--rsv-nav-item-height": `${tokens.layout.navItemHeight}px`,
  };
  tokens.chart.forEach((c, i) => (variables[`--rsv-chart-${i + 1}`] = c));
  return { variables, light: semantic(tokens.surface.light), dark: semantic(tokens.surface.dark) };
};

/** Categorical chart colors, in order (navy, green, gold, ...). */
export const chartColors = tokens.chart;
export const layoutTokens = tokens.layout;

export default theme;

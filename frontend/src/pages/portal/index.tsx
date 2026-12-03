import { Link } from "react-router-dom";
import { Avatar, Button, Menu, Tooltip, UnstyledButton, useMantineColorScheme } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { useUser } from "@/context/UserContext";
import { useSystemAccess } from "@/context/SystemAccessContext";
import useLogout from "@/hooks/useLogout";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import { getRoleLabel } from "@/utils/constants/roles";
import paths from "@/utils/constants/paths";
import systems, { PUBLIC_WEBSITE_URL } from "@/utils/constants/systems";
import { outlineIcons, navIcons, solidIcons } from "@/components/icons";
import Img from "@/components/ui/img";
import { CardGridSkeleton } from "@/components/ui/sections/loading";
import ErrorSection from "@/components/ui/sections/error";
import SystemCard from "./_components/system-card";
import logo from "@/assets/logo_no_bg.png";

const NEXT_COLOR_SCHEME = { light: "dark", dark: "auto", auto: "light" } as const;
const COLOR_SCHEME_ICON = { light: navIcons.Light, dark: navIcons.Dark, auto: navIcons.System };

// Central Business Portal - the common entry point after login. It shows ONLY the applications the
// signed-in user can open: a system appears when GET /me/systems (backend-verified, via
// SystemAccessContext) reports it active for this user. Systems without access are not rendered at
// all - not even as disabled cards. Hiding a card is presentation only: every application's routes
// stay behind SystemGuard (frontend) and its own access middleware (backend), so a direct URL to an
// application the user cannot open is still refused.
export default function Portal() {
  const { translate, translations, language } = useLanguage();
  useDocumentTitle(`${translate("Central Business Portal", "البوابة المركزية للأعمال")} | ${translations.appName}`);

  const { user } = useUser();
  const { systems: access, loading, error, reFetch } = useSystemAccess();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const logout = useLogout();

  const themeLabel = translate(
    { light: "Light theme (switch)", dark: "Dark theme (switch)", auto: "System theme (switch)" }[colorScheme],
    { light: "المظهر الفاتح (تبديل)", dark: "المظهر الداكن (تبديل)", auto: "مظهر النظام (تبديل)" }[colorScheme],
  );
  const SchemeIcon = COLOR_SCHEME_ICON[colorScheme];

  // The applications this user can open - nothing else is rendered.
  const available = systems.filter((s) => !!s.entryRoute && !!access?.[s.id]?.active);

  const firstName = user?.name?.trim().split(/\s+/)[0] || "";
  const initial = user?.name?.trim().charAt(0).toLocaleUpperCase() || "?";
  const roleLabel = user ? getRoleLabel(user.role, language) : "";
  const today = new Intl.DateTimeFormat(language === "ar-EG" ? "ar-EG" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
  const usersPath = `/${paths.portal}/${paths.platformAdmin}/${paths.users}`;

  return (
    <div className="flex min-h-screen flex-col bg-page">
      {/* Same brand block, surface, border and height as the shared app shell header. */}
      <header className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
        <div className="mx-auto flex min-h-header max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Img src={logo || ""} alt={translations.appName} className="h-9 w-9 shrink-0 rounded-md bg-white" />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[15px] font-semibold text-ink">Reservia</p>
              <p className="truncate text-xs text-ink-muted">{translate("Central Business Portal", "البوابة المركزية للأعمال")}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {user?.platformAdmin && (
              <Link to={usersPath} className="hidden sm:block">
                <Button variant="light" size="xs" leftSection={<outlineIcons.ShieldCheck size={15} />}>
                  {translate("User Management", "إدارة المستخدمين")}
                </Button>
              </Link>
            )}

            <Tooltip label={themeLabel} withArrow>
              <button
                type="button"
                onClick={() => setColorScheme(NEXT_COLOR_SCHEME[colorScheme])}
                aria-label={themeLabel}
                className="flex h-9 w-9 items-center justify-center rounded-md text-ink-muted outline-none hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-primary-400"
              >
                <SchemeIcon size={18} />
              </button>
            </Tooltip>

            <Menu position="bottom-end" width={240} withinPortal>
              <Menu.Target>
                <UnstyledButton
                  aria-label={translate("Account menu", "قائمة الحساب")}
                  className="flex items-center gap-2 rounded-md py-1 pe-2 ps-1 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-primary-400"
                >
                  <Avatar radius="xl" size={32} color="primary" variant="filled">
                    {initial}
                  </Avatar>
                  <span className="hidden text-start leading-tight md:block">
                    <span className="block max-w-[160px] truncate text-[13px] font-medium text-ink">{user?.name}</span>
                    <span className="block max-w-[160px] truncate text-[11.5px] text-ink-muted">{roleLabel}</span>
                  </span>
                  <navIcons.Chevron size={14} className="hidden text-ink-muted md:block" aria-hidden />
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>
                  <span className="block truncate text-[13px] font-medium text-ink">{user?.name}</span>
                  <span className="block truncate text-xs font-normal">{user?.email}</span>
                </Menu.Label>
                <Menu.Divider />
                <Menu.Item component={Link} to={`/${paths.profile}`} leftSection={<outlineIcons.User size={16} />}>
                  {translate("My Profile", "ملفي الشخصي")}
                </Menu.Item>
                {user?.platformAdmin && (
                  <Menu.Item component={Link} to={usersPath} leftSection={<outlineIcons.ShieldCheck size={16} />}>
                    {translate("User Management", "إدارة المستخدمين")}
                  </Menu.Item>
                )}
                <Menu.Divider />
                <Menu.Item color="red" leftSection={<navIcons.Exit size={16} />} onClick={() => logout()}>
                  {translate("Logout", "تسجيل الخروج")}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
        <section className="mb-8">
          <p className="text-xs font-medium text-ink-muted">{today}</p>
          <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-ink sm:text-[26px]">
            {translate(`Welcome back${firstName ? `, ${firstName}` : ""}`, `مرحباً بعودتك${firstName ? `، ${firstName}` : ""}`)}
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
            {translate(
              "Your entry point to Reservia's business applications. Choose an application to continue.",
              "نقطة دخولك إلى تطبيقات أعمال ريزيرفيا. اختر تطبيقاً للمتابعة.",
            )}
          </p>
        </section>

        <section aria-labelledby="portal-apps-heading">
          <div className="mb-4 flex items-center gap-2">
            <h2 id="portal-apps-heading" className="text-[17px] font-semibold text-ink sm:text-lg">
              {translate("Your applications", "تطبيقاتك")}
            </h2>
            {!loading && !error && available.length > 0 && (
              <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-ink-secondary">{available.length}</span>
            )}
          </div>

          {loading ? (
            <div role="status" aria-live="polite" aria-busy="true">
              <span className="sr-only">{translate("Loading your applications...", "جاري تحميل تطبيقاتك...")}</span>
              <CardGridSkeleton count={3} />
            </div>
          ) : error ? (
            <ErrorSection
              errorTitle={translate("We couldn't load your applications", "تعذر تحميل تطبيقاتك")}
              errorMessage={error}
              button={{ text: translate("Try again", "حاول مرة أخرى"), onClick: reFetch }}
            />
          ) : available.length === 0 ? (
            <div className="rsv-fade-in flex flex-col items-center rounded-lg border border-dashed border-line-strong bg-surface px-6 py-14 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
                <outlineIcons.Lock size={22} aria-hidden />
              </span>
              <h3 className="mt-4 text-base font-semibold text-ink">{translate("No applications assigned yet", "لم يتم تعيين أي تطبيقات بعد")}</h3>
              <p className="mt-1 max-w-md text-sm text-ink-muted">
                {translate(
                  "Your account doesn't have access to any Reservia application yet. Contact your administrator to request access.",
                  "لا يملك حسابك صلاحية الوصول إلى أي تطبيق من تطبيقات ريزيرفيا حتى الآن. يرجى التواصل مع المسؤول لطلب الوصول.",
                )}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button variant="default" size="sm" onClick={reFetch} leftSection={<solidIcons.ArrowPath size={14} />}>
                  {translate("Check again", "تحقق مرة أخرى")}
                </Button>
                <Button component={Link} to={`/${paths.profile}`} variant="subtle" size="sm">
                  {translate("My Profile", "ملفي الشخصي")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="rsv-fade-in grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {available.map((system) => (
                <SystemCard
                  key={system.id}
                  id={system.id}
                  icon={system.icon}
                  name={system.name}
                  description={system.description}
                  entryRoute={system.entryRoute!}
                  role={access?.[system.id]?.role ?? null}
                />
              ))}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-ink-muted sm:px-6">
          <span>© {new Date().getFullYear()} Reservia Integrated Energy Solutions</span>
          {PUBLIC_WEBSITE_URL && (
            <a href={PUBLIC_WEBSITE_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded hover:text-ink hover:underline">
              {translate("Visit the public website", "زيارة الموقع العام")}
              <solidIcons.ExternalLink size={12} aria-hidden />
            </a>
          )}
        </div>
      </footer>
    </div>
  );
}

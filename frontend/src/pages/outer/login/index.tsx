import { useState } from "react";
import { Link } from "react-router-dom";
import { Alert, Button, Checkbox, PasswordInput, TextInput, Tooltip, useMantineColorScheme } from "@mantine/core";
import paths from "@/utils/constants/paths";
import handleRequest from "@/utils/helpers/handle-request";
import extractUserInfo from "@/utils/helpers/extract-user-info";
import { rememberUser } from "@/utils/helpers/local-storage";
import apiRequest from "@/utils/helpers/api-request";
import useDocumentTitle from "@/hooks/useDocumentTitle";
import useFetchingStatus from "@/hooks/useFetchingStatus";
import { useUser } from "@/context/UserContext";
import { useLanguage } from "@/context/LanguageContext";
import systems from "@/utils/constants/systems";
import { outlineIcons, solidIcons, navIcons } from "@/components/icons";
import Img from "@/components/ui/img";
import logo from "@/assets/logo_no_bg.png";

const NEXT_COLOR_SCHEME = { light: "dark", dark: "auto", auto: "light" } as const;
const COLOR_SCHEME_ICON = { light: navIcons.Light, dark: navIcons.Dark, auto: navIcons.System };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Sign-in page (UI/UX modernization). Split screen on large screens - a calm brand panel naming the
// business applications behind this one sign-in, and the sign-in card - collapsing to a single
// centered card on tablet and mobile. The sign-in itself is unchanged: the same POST auth/login,
// the same setUser + "remember me", and AuthGaurd still decides where a signed-in user lands
// (state.from, forced password change, Portal / profile).
export default function Login() {
  const { language, translate, translations, toggleLanguage } = useLanguage();
  const { colorScheme, setColorScheme } = useMantineColorScheme();

  const title = translate("Sign in", "تسجيل الدخول");
  useDocumentTitle(`${translate("Login", "تسجيل الدخول")} | ${translations.appName}`);

  const { setUser } = useUser();

  const [email, setEmail] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [remember, setRemember] = useState<boolean>(true);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [capsLock, setCapsLock] = useState(false);

  const { loading, setLoading, error, setError } = useFetchingStatus();

  const themeLabel = translate(
    { light: "Light theme (switch)", dark: "Dark theme (switch)", auto: "System theme (switch)" }[colorScheme],
    { light: "المظهر الفاتح (تبديل)", dark: "المظهر الداكن (تبديل)", auto: "مظهر النظام (تبديل)" }[colorScheme],
  );
  const SchemeIcon = COLOR_SCHEME_ICON[colorScheme];

  function validate() {
    const next: { email?: string; password?: string } = {};
    const trimmed = email.trim();
    if (!trimmed) next.email = translate("Enter your email address", "أدخل بريدك الإلكتروني");
    else if (!EMAIL_RE.test(trimmed)) next.email = translate("Enter a valid email address", "أدخل بريداً إلكترونياً صحيحاً");
    if (!password) next.password = translate("Enter your password", "أدخل كلمة المرور");
    setFieldErrors(next);
    return !next.email && !next.password;
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (loading || !validate()) return;
    handleRequest(language, setLoading, setError, async () => {
      const data = await apiRequest({
        method: "POST",
        url: "auth/login",
        data: { email, password },
        credentials: "include",
        language,
      });
      setUser(extractUserInfo(data));
      remember && rememberUser();
    });
  }

  const onPasswordKey = (e: React.KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.("CapsLock") ?? false);

  return (
    <div className="flex min-h-screen bg-page">
      {/* Brand panel (large screens only): who this sign-in is for - plain facts, no statistics. */}
      <aside className="relative hidden w-[44%] max-w-[600px] shrink-0 flex-col justify-between overflow-hidden bg-primary-700 px-12 py-10 text-white lg:flex">
        <div className="flex items-center gap-3">
          <Img src={logo || ""} alt={translations.appName} className="h-10 w-10 shrink-0 rounded-md p-0.5" style={{ background: "#fff" }} />
          <div className="leading-tight">
            <div className="text-[15px] font-semibold">Reservia</div>
            <div className="text-xs text-white/70">{translate("Central Business Portal", "البوابة المركزية للأعمال")}</div>
          </div>
        </div>

        <div className="max-w-md">
          <div className="text-[26px] font-semibold leading-snug tracking-tight">
            {translate("One secure sign-in for Reservia's business applications.", "تسجيل دخول آمن واحد لجميع تطبيقات أعمال ريزيرفيا.")}
          </div>
          <ul className="mt-8 flex flex-col gap-4">
            {systems.map((s) => {
              const Icon = outlineIcons[s.icon];
              return (
                <li key={s.id} className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/10 text-white/90">
                    <Icon size={16} aria-hidden />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{translate(s.name.en, s.name.ar)}</div>
                    <div className="line-clamp-1 text-[13px] text-white/65">{translate(s.description.en, s.description.ar)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="text-xs text-white/60">© {new Date().getFullYear()} Reservia Integrated Energy Solutions</div>
      </aside>

      {/* Sign-in side. */}
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-end gap-1 px-4 pt-4 sm:px-6">
          <Button variant="subtle" color="gray" size="sm" onClick={toggleLanguage} aria-label={translate("Switch to Arabic", "التبديل إلى الإنجليزية")}>
            {translate("العربية", "English")}
          </Button>
          <Tooltip label={themeLabel} withArrow>
            <button
              type="button"
              onClick={() => setColorScheme(NEXT_COLOR_SCHEME[colorScheme])}
              aria-label={themeLabel}
              className="flex h-10 w-10 items-center justify-center rounded-md text-ink-muted outline-none hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-primary-400"
            >
              <SchemeIcon size={18} />
            </button>
          </Tooltip>
        </div>

        <div className="flex flex-1 items-center justify-center px-4 pb-16 pt-6 sm:px-6">
          <div className="w-full max-w-[420px] animate-fade-in">
            {/* Brand (tablet / mobile, where the panel is hidden). */}
            <div className="mb-8 flex flex-col items-center gap-3 text-center lg:hidden">
              <Img src={logo || ""} alt={translations.appName} className="h-14 w-14 rounded-lg p-1 shadow-card" style={{ background: "#fff" }} />
              <div className="leading-tight">
                <div className="text-base font-semibold text-ink">Reservia</div>
                <div className="text-xs text-ink-muted">{translate("Central Business Portal", "البوابة المركزية للأعمال")}</div>
              </div>
            </div>

            <div className="rounded-xl border border-line bg-surface p-6 shadow-card sm:p-8">
              <h1 className="text-[24px] font-semibold tracking-tight text-ink">{title}</h1>
              <div className="mt-1 text-sm text-ink-muted">{translate("Use your Reservia work account to continue.", "استخدم حساب العمل الخاص بك في ريزيرفيا للمتابعة.")}</div>

              <form onSubmit={onSubmit} noValidate className="mt-6 flex flex-col gap-4" aria-busy={loading}>
                {error && (
                  <Alert
                    role="alert"
                    color="red"
                    variant="light"
                    title={translate("Couldn't sign you in", "تعذر تسجيل الدخول")}
                    icon={<solidIcons.ExclamationCircle />}
                    className="animate-fade-in"
                  >
                    {error}
                  </Alert>
                )}

                <TextInput
                  label={translate("Email", "البريد الإلكتروني")}
                  placeholder="name@reservia-energy.com"
                  type="email"
                  name="email"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  autoFocus
                  size="md"
                  dir="ltr"
                  value={email}
                  disabled={loading}
                  error={fieldErrors.email}
                  onChange={(e) => {
                    setEmail(e.currentTarget.value);
                    if (fieldErrors.email) setFieldErrors((f) => ({ ...f, email: undefined }));
                    if (error) setError("");
                  }}
                  onBlur={() => email.trim() && !EMAIL_RE.test(email.trim()) && setFieldErrors((f) => ({ ...f, email: translate("Enter a valid email address", "أدخل بريداً إلكترونياً صحيحاً") }))}
                />

                <PasswordInput
                  label={translate("Password", "كلمة المرور")}
                  placeholder={translate("Your password", "كلمة المرور")}
                  name="password"
                  autoComplete="current-password"
                  required
                  size="md"
                  value={password}
                  disabled={loading}
                  error={fieldErrors.password}
                  description={capsLock ? translate("Caps Lock is on", "مفتاح الأحرف الكبيرة مفعل") : undefined}
                  visibilityToggleButtonProps={{ "aria-label": translate("Show or hide password", "إظهار أو إخفاء كلمة المرور") }}
                  onKeyUp={onPasswordKey}
                  onKeyDown={onPasswordKey}
                  onChange={(e) => {
                    setPassword(e.currentTarget.value);
                    if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: undefined }));
                    if (error) setError("");
                  }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Checkbox label={translate("Remember me", "تذكرني")} checked={remember} disabled={loading} onChange={() => setRemember(!remember)} />
                  <Link
                    to={`/${paths.forgotPassword}`}
                    className="rounded py-2 text-sm font-medium text-[var(--mantine-color-primary-light-color)] hover:underline"
                  >
                    {translate("Forgot password?", "نسيت كلمة المرور؟")}
                  </Link>
                </div>

                <Button type="submit" size="md" fullWidth loading={loading} className="mt-1">
                  {translate("Sign in", "تسجيل الدخول")}
                </Button>
              </form>
            </div>

            <div className="mt-6 text-center text-[13px] text-ink-muted">
              {translate("Need access? Contact your administrator.", "تحتاج إلى صلاحية وصول؟ تواصل مع المسؤول.")}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

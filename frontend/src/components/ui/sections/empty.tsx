import { useLanguage } from "@/context/LanguageContext";
import translate from "@/utils/helpers/translate";
import defaultImage from "@/assets/hot-air-balloon.png";
import Img from "@/components/ui/img";
import { outlineIcons } from "@/components/icons";

type Props = {
  message?: string;
  img?: string | null;
  useDefaultImg?: boolean;
  className?: string;
  children?: React.ReactNode;
};

// "Nothing here yet": a quiet dashed panel with an icon (or the caller's image), the message and any
// actions the caller passes as children.
export default function EmptySection({ message = "", img = null, useDefaultImg = false, className = "", children }: Props) {
  const { language } = useLanguage();

  return (
    <section className={`rsv-fade-in flex-center flex-1 flex-col gap-3 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-10 text-center ${className}`}>
      {img ? (
        <Img src={img} alt={message || translate(language, "Empty", "فارغ")} height="65px" />
      ) : useDefaultImg ? (
        <Img src={defaultImage} alt={message || translate(language, "Empty", "فارغ")} height="50px" />
      ) : (
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
          <outlineIcons.Box size={18} aria-hidden />
        </span>
      )}
      <p className="max-w-md text-ink-muted">{message || translate(language, "Empty", "فارغ")}</p>
      {children}
    </section>
  );
}

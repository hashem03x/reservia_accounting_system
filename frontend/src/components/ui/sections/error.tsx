import { Button } from "@mantine/core";
import { solidIcons } from "@/components/icons";

type Props = {
  errorTitle: string;
  errorMessage: string;
  button?: {
    text: string;
    onClick: () => void;
  };
  className?: string;
};

// A failed load: what went wrong, the server's message and (usually) a retry. Uses Mantine's red
// `-light` variables, so it reads calmly in both light and dark mode; role="alert" announces it.
export default function ErrorSection({ errorTitle, errorMessage, button, className = "" }: Props) {
  return (
    <section
      role="alert"
      className={`rsv-fade-in flex-center flex-1 flex-col gap-3 rounded-lg border border-[var(--mantine-color-red-light-hover)] bg-[var(--mantine-color-red-light)] px-6 py-10 text-center ${className}`}
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface text-[var(--mantine-color-red-light-color)]">
        <solidIcons.ExclamationCircle size={20} aria-hidden />
      </span>
      <div className="flex-center flex-col gap-1">
        <span className="max-w-[520px] text-[15px] font-semibold text-ink">{errorTitle}</span>
        <span className="max-w-[520px] text-[13px] text-[var(--mantine-color-red-light-color)]">{errorMessage}</span>
      </div>
      {button && (
        <Button variant="default" size="sm" className="mt-1" onClick={button.onClick}>
          {button.text}
        </Button>
      )}
    </section>
  );
}

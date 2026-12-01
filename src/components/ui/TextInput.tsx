import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";

import styles from "./TextInput.module.css";

interface Props extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode;
  size?: never;
  large?: boolean;
}

export const TextInput = forwardRef<HTMLInputElement, Props>(function TextInput({ icon, large, className, ...rest }, ref) {
  return (
    <span className={[styles.wrap, large && styles.large, className].filter(Boolean).join(" ")}>
      {icon && <span className={styles.icon}>{icon}</span>}
      <input ref={ref} className={styles.input} data-has-icon={icon ? "" : undefined} spellCheck={false} {...rest} />
    </span>
  );
});

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={[styles.textarea, props.className].filter(Boolean).join(" ")} />;
}

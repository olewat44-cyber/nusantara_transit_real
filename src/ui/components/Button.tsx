import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly active?: boolean;
  readonly block?: boolean;
  readonly children: ReactNode;
}

export function Button({
  variant = 'secondary',
  active = false,
  block = false,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps): React.JSX.Element {
  const classes = [
    'nt-btn',
    `nt-btn--${variant}`,
    active ? 'is-active' : '',
    block ? 'is-block' : '',
    className ?? '',
  ]
    .filter((part) => part.length > 0)
    .join(' ');
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

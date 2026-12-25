import type { FC, ReactNode } from 'react';

interface Props {
  title: string;
  className?: string;
  /** Beside the title: a status or a button. */
  aside?: ReactNode;
  children: ReactNode;
}

export const Module: FC<Props> = ({ title, className = '', aside, children }) => (
  <section className={`module ${className}`}>
    <div className="module-header">
      <h2>{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export const Pill: FC<{ on: boolean; children: ReactNode }> = ({ on, children }) => (
  <span className={`status-pill ${on ? 'active' : 'inactive'}`}>{children}</span>
);

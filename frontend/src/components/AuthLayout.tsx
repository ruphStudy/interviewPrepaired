import React from 'react';
import BrandMark from './BrandMark';
import interviewerImage from '../assets/media/interviewer-idle.png';

/**
 * Shared two-panel layout for the signed-out screens (UI-2, mockup 01-login):
 * login, register, forgot password, reset password and email verification.
 *
 * Left: the always-dark "night room" panel with the interviewer photo. It is
 * decorative, so it is hidden below the `lg` breakpoint and the form comes
 * first on phones and tablets. Right: the page's own form/content, unchanged
 * in behaviour — this component only provides the frame.
 */
interface AuthLayoutProps {
  title: string;
  subtitle?: React.ReactNode;
  /** Optional status icon shown above the title (email verification states). */
  icon?: React.ReactNode;
  children?: React.ReactNode;
}

const AuthLayout: React.FC<AuthLayoutProps> = ({ title, subtitle, icon, children }) => (
  <div className="min-h-screen flex bg-mentor-bg dark:bg-future-bg">
    <aside className="hidden lg:flex lg:w-1/2 flex-col justify-between gap-8 bg-future-bg text-future-text px-12 xl:px-14 py-12 border-r border-transparent dark:border-future-border">
      <BrandMark size="lg" tone="onDark" />

      <div className="flex flex-col gap-6">
        <figure className="relative m-0 rounded-3xl overflow-hidden aspect-video bg-future-card">
          <img
            src={interviewerImage}
            alt=""
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover block"
          />
          <figcaption className="absolute left-4 right-4 bottom-4 px-[18px] py-3.5 rounded-2xl bg-future-bg/90 text-[17px] font-semibold leading-snug text-future-text">
            “Tell me about yourself.”
          </figcaption>
        </figure>
        <p className="m-0 text-4xl xl:text-[46px] leading-[1.08] font-extrabold tracking-[-0.025em] text-future-text">
          Practise today. Walk in ready.
        </p>
        <p className="m-0 max-w-[480px] text-[17px] leading-relaxed text-future-muted">
          Speak with an AI interviewer, then see what to improve before the real one.
        </p>
      </div>

      <p className="m-0 text-sm text-future-muted">Voice or typed answers</p>
    </aside>

    <main className="flex-1 min-w-0 flex items-center justify-center px-5 py-10 sm:px-10 sm:py-12 bg-mentor-bg dark:bg-future-card">
      <div className="w-full max-w-[400px]">
        <div className="lg:hidden mb-8">
          <BrandMark size="lg" />
        </div>
        {icon && <div className="mb-5">{icon}</div>}
        <h1 className="m-0 text-[28px] sm:text-[32px] leading-tight font-extrabold tracking-[-0.02em] text-mentor-text dark:text-future-text">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-2 mb-0 text-base text-mentor-text-secondary dark:text-future-secondary">{subtitle}</p>
        )}
        <div className="mt-8">{children}</div>
      </div>
    </main>
  </div>
);

/* Shared class strings so every auth form uses the same field, label, button and link styling. */
export const authInputClass =
  'input min-h-[50px] px-4 text-base rounded-xl border-[1.5px] border-mentor-border-strong';
export const authLabelClass = 'label mb-2 font-bold text-mentor-text dark:text-future-text';
export const authSubmitClass = 'btn btn-primary w-full min-h-[52px] text-base font-bold rounded-xl';
export const authLinkClass =
  'font-bold text-primary-600 underline underline-offset-2 hover:text-primary-700 dark:text-future-violet dark:hover:text-future-violet-hover';
export const authCheckboxClass =
  'mt-0.5 h-4 w-4 shrink-0 rounded border-mentor-border-strong accent-primary-600 dark:accent-future-violet';

export default AuthLayout;

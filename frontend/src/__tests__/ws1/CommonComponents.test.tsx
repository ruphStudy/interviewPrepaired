import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import BrandMark from '../../components/BrandMark';
import AuthLayout from '../../components/AuthLayout';
import { APP_NAME, BRAND_WORDMARK } from '../../config/brand';

describe('BrandMark', () => {
  it('[TC-FE-UI-020] shows the two-part wordmark that spells the product name, with the icon tile hidden from assistive tech', () => {
    const { container } = render(<BrandMark />);
    expect(`${BRAND_WORDMARK.lead}${BRAND_WORDMARK.accent}`).toBe(APP_NAME);
    expect(container).toHaveTextContent(APP_NAME);
    const accent = screen.getByText(BRAND_WORDMARK.accent);
    expect(accent.tagName).toBe('SPAN');
    expect(accent.parentElement).toHaveTextContent(APP_NAME);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('[TC-FE-UI-021] icon-only mode drops the wordmark and exposes the tile as an image named after the product', () => {
    const { container } = render(<BrandMark iconOnly size="sm" />);
    expect(screen.getByRole('img', { name: APP_NAME })).toBeInTheDocument();
    expect(container).not.toHaveTextContent(APP_NAME);
  });

  it('[TC-FE-UI-022] the onDark tone keeps the always-dark colours instead of theme-dependent ones', () => {
    const { container: auto } = render(<BrandMark />);
    const { container: dark } = render(<BrandMark tone="onDark" />);
    const autoTile = auto.querySelector('[aria-hidden="true"]') as HTMLElement;
    const darkTile = dark.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(autoTile.className).toMatch(/dark:bg-future-violet/);
    expect(darkTile.className).not.toMatch(/dark:/);
    expect(darkTile.className).toMatch(/bg-future-violet/);
  });
});

describe('AuthLayout', () => {
  it('[TC-FE-UI-023] renders the page title as the only h1, the subtitle, the status icon and the form content in the main landmark', () => {
    render(
      <AuthLayout title="Welcome back" subtitle="Sign in to continue." icon={<span data-testid="status-icon" />}>
        <form aria-label="Sign in form" />
      </AuthLayout>
    );
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 1, name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(within(main).getByText('Sign in to continue.')).toBeInTheDocument();
    expect(within(main).getByTestId('status-icon')).toBeInTheDocument();
    expect(within(main).getByRole('form', { name: 'Sign in form' })).toBeInTheDocument();
  });

  it('[TC-FE-UI-024] the decorative interviewer image is presentational (empty alt) and the brand appears for small screens', () => {
    const { container } = render(<AuthLayout title="Create your account" />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect(img).toHaveAttribute('alt', '');
    expect(screen.queryByRole('img', { name: /interviewer/i })).not.toBeInTheDocument();
    // Brand in the decorative panel and again above the form for phones.
    expect(within(screen.getByRole('main')).getByText(BRAND_WORDMARK.accent)).toBeInTheDocument();
    expect(screen.getByRole('complementary')).toHaveTextContent(APP_NAME);
  });

  it('[TC-FE-UI-025] without a subtitle or icon nothing empty is rendered in their place', () => {
    render(<AuthLayout title="Only a title" />);
    const main = screen.getByRole('main');
    const heading = within(main).getByRole('heading', { level: 1 });
    expect(heading.nextElementSibling?.tagName).toBe('DIV');
    expect(within(main).queryByRole('paragraph')).not.toBeInTheDocument();
  });
});

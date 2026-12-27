"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import i18next from "i18next";
import { usePathname } from "next/navigation";
import styles from "./ErrorBoundary.module.scss";

interface Props {
  children: ReactNode;
  /** Кастомный fallback — если не передан, рендерится дефолтный */
  fallback?: ReactNode;
  /** Заголовок для дефолтного fallback */
  title?: string;
}

interface State {
  hasError: boolean;
}

/** Another address is another page: the screen of a failure does not stay on it. */
export function ErrorBoundary(props: Props) {
  return <ErrorBoundaryView {...props} pathname={usePathname()} />;
}

class ErrorBoundaryView extends Component<Props & { pathname: string | null }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidUpdate(previousProps: { pathname: string | null }, previousState: State) {
    if (previousState.hasError && previousProps.pathname !== this.props.pathname) this.handleReset();
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // В продакшне здесь был бы Sentry / другой трекер
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;

      return (
        <div className={styles.wrap} role="alert">
          <div className={styles.inner}>
            <div className={styles.icon} aria-hidden="true">⚠</div>
            <h2 className={styles.title}>
              {this.props.title ?? i18next.t("errorBoundary.title")}
            </h2>
            <p className={styles.message}>
              {i18next.t("errorBoundary.message")}
            </p>
            <button
              type="button"
              className={styles.btn}
              onClick={this.handleReset}
            >
              {i18next.t("common.retry")}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

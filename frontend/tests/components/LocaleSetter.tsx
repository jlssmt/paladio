import React from 'react';
import { useTranslation } from '../../src/hooks/useTranslation';

export function LocaleSetter({ locale, children }: { locale: string; children: React.ReactNode }) {
  const { setLocale } = useTranslation();
  React.useEffect(() => {
    void setLocale(locale);
  }, [locale, setLocale]);
  return <>{children}</>;
}

'use client';

import {
  Combobox as UiCombobox,
  DatePicker as UiDatePicker,
  DateTimePicker as UiDateTimePicker,
  Select as UiSelect,
  TimeField as UiTimeField,
  type ComboboxProps,
  type DatePickerProps,
  type DateTimePickerProps,
  type PickerLabels,
  type SelectProps,
  type TimeFieldProps,
} from '@plan/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';

/** Design-system form controls with this app's translated labels and the active locale. */

function usePickerLabels(): PickerLabels {
  const t = useTranslations('common.controls');
  return useMemo(
    () => ({
      pickDate: t('pickDate'),
      chooseDate: t('chooseDate'),
      today: t('today'),
      clear: t('clear'),
      previousMonth: t('previousMonth'),
      nextMonth: t('nextMonth'),
      month: t('month'),
      year: t('year'),
      pickTime: t('pickTime'),
      time: t('time'),
      badTime: t('badTime'),
    }),
    [t],
  );
}

export interface AppSelectProps extends Omit<SelectProps, 'emptyLabel'> {
  /** Adds a leading option with an empty value (e.g. "All" / "None") and shows its label when nothing is chosen. */
  emptyOption?: string;
}

export function Select({ emptyOption, options, placeholder, ...rest }: AppSelectProps) {
  const t = useTranslations('common.controls');
  const all = useMemo(
    () => (emptyOption === undefined ? options : [{ value: '', label: emptyOption }, ...options]),
    [emptyOption, options],
  );
  return (
    <UiSelect
      {...rest}
      options={all}
      placeholder={placeholder ?? emptyOption ?? t('selectPlaceholder')}
      emptyLabel={t('noResults')}
    />
  );
}

export function Combobox(props: Omit<ComboboxProps, 'emptyLabel'>) {
  const t = useTranslations('common.controls');
  return <UiCombobox {...props} emptyLabel={t('noResults')} />;
}

export function DatePicker(props: Omit<DatePickerProps, 'labels' | 'locale'>) {
  const labels = usePickerLabels();
  const locale = useLocale();
  return <UiDatePicker {...props} labels={labels} locale={locale} />;
}

export function DateTimePicker(props: Omit<DateTimePickerProps, 'labels' | 'locale'>) {
  const labels = usePickerLabels();
  const locale = useLocale();
  return <UiDateTimePicker {...props} labels={labels} locale={locale} />;
}

export function TimeField(props: Omit<TimeFieldProps, 'labels' | 'locale'>) {
  const labels = usePickerLabels();
  const locale = useLocale();
  return <UiTimeField {...props} labels={labels} locale={locale} />;
}

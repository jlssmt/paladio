"use client";

import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@/hooks/useTranslation';
import { useAnimatedMount } from '@/hooks/useAnimatedMount';

export interface CustomSelectOption<T extends string = string> {
  value: T;
  label: string;
  badge?: React.ReactNode;
}

interface CustomSelectProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: CustomSelectOption<T>[];
  label?: string;
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  portalMenu?: boolean;
  style?: React.CSSProperties;
  buttonStyle?: React.CSSProperties;
  menuStyle?: React.CSSProperties;
}

function getPortalMenuPosition(rect: DOMRect, viewportHeight: number) {
  const gap = 4;
  const margin = 8;
  const spaceAbove = Math.max(0, rect.top - gap - margin);
  const spaceBelow = Math.max(0, viewportHeight - rect.bottom - gap - margin);
  const opensAbove = spaceAbove > spaceBelow;
  return {
    top: opensAbove ? 0 : rect.bottom + gap,
    bottom: opensAbove ? viewportHeight - rect.top + gap : 0,
    left: rect.left,
    width: rect.width,
    maxHeight: Math.min(220, opensAbove ? spaceAbove : spaceBelow),
    opensAbove,
  };
}

export function CustomSelect<T extends string = string>({
  value,
  onChange,
  options,
  label,
  placeholder,
  id,
  disabled = false,
  portalMenu = false,
  style,
  buttonStyle,
  menuStyle,
}: CustomSelectProps<T>) {
  const { t } = useTranslation();
  const resolvedPlaceholder = placeholder ?? t('wallet.select_placeholder');
  const [isOpen, setIsOpen] = useState(false);
  const [portalHost, setPortalHost] = useState<Element | null>(null);
  const [portalPosition, setPortalPosition] = useState<ReturnType<typeof getPortalMenuPosition> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const menuMount = useAnimatedMount(isOpen, 130);

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setIsOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && isOpen) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !portalMenu) return;
    const updatePosition = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) setPortalPosition(getPortalMenuPosition(rect, window.innerHeight));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, portalMenu]);

  const portalizeMenu = (menu: React.ReactNode) => portalHost ? createPortal(menu, portalHost) : menu;

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        fontFamily: 'var(--font-mono, monospace)',
        ...style,
      }}
    >
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={(event) => {
          if (disabled) return;
          if (portalMenu && !isOpen) {
            setPortalHost(event.currentTarget.closest('[role="dialog"]'));
            const rect = event.currentTarget.getBoundingClientRect();
            setPortalPosition(getPortalMenuPosition(rect, window.innerHeight));
          }
          setIsOpen((prev) => !prev);
        }}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={label || t('wallet.select_option')}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'var(--color-surface-card)',
          border: `1px solid ${isOpen ? 'var(--color-accent-primary)' : 'var(--color-border-input)'}`,
          borderRadius: '6px',
          padding: '8px 10px',
          color: 'var(--color-text-primary)',
          fontSize: '12px',
          cursor: disabled ? 'not-allowed' : 'pointer',
          boxShadow: isOpen ? '0 0 0 2px var(--color-focus-ring)' : 'none',
          transition: 'border-color var(--transition-fast), box-shadow var(--transition-fast)',
          opacity: disabled ? 0.6 : 1,
          ...buttonStyle,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden' }}>
          {selectedOption?.badge}
          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {selectedOption ? selectedOption.label : resolvedPlaceholder}
          </span>
        </div>
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="var(--color-text-muted)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform var(--transition-snappy)',
            flexShrink: 0,
            marginLeft: '6px',
          }}
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {menuMount.shouldRender && portalizeMenu(
        <ul
          ref={menuRef}
          role="listbox"
          className="paladio-popover"
          data-state={menuMount.dataState}
          data-origin={portalMenu && portalPosition?.opensAbove ? 'bottom-left' : 'top-left'}
          style={{
            position: portalMenu ? 'fixed' : 'absolute',
            top: portalMenu ? (portalPosition?.opensAbove ? 'auto' : portalPosition?.top ?? 0) : 'calc(100% + 4px)',
            bottom: portalMenu ? (portalPosition?.opensAbove ? portalPosition.bottom : 'auto') : 'auto',
            left: portalMenu ? portalPosition?.left ?? 0 : 0,
            minWidth: portalMenu ? portalPosition?.width ?? '100%' : '100%',
            width: portalMenu ? portalPosition?.width ?? '100%' : 'max-content',
            maxWidth: portalMenu ? 'calc(100vw - 16px)' : '280px',
            zIndex: portalMenu ? 10000 : 50,
            background: 'var(--color-surface-card)',
            border: '1px solid var(--color-border-subtle)',
            borderRadius: '10px',
            boxShadow: 'var(--shadow-dropdown, 0 8px 24px rgba(0, 0, 0, 0.15))',
            maxHeight: portalMenu ? portalPosition?.maxHeight ?? '220px' : '220px',
            overflowY: 'auto',
            padding: '4px',
            margin: 0,
            listStyle: 'none',
            ...menuStyle,
          }}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <li
                key={opt.value}
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(opt.value);
                  setIsOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '7px 10px',
                  borderRadius: '4px',
                  fontSize: '12px',
                  color: isSelected ? 'var(--color-accent-teal)' : 'var(--color-text-primary)',
                  background: isSelected ? 'var(--color-accent-teal-soft)' : 'transparent',
                  fontWeight: isSelected ? 700 : 500,
                  cursor: 'pointer',
                  transition: 'background 0.1s ease',
                }}
                onMouseEnter={(e) => {
                  if (!isSelected) e.currentTarget.style.background = 'var(--color-surface-hover)';
                }}
                onMouseLeave={(e) => {
                  if (!isSelected) e.currentTarget.style.background = 'transparent';
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {opt.badge}
                  <span>{opt.label}</span>
                </div>
                {isSelected && (
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--color-accent-teal)"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

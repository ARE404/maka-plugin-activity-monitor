/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { colorScheme, platform, Text, View, type JSX, type ViewStyle } from 'nsh';
import { Button as BaseButton, Tooltip } from 'nsh/base';
import { PanelIcon, type PanelIconName } from './icons';

const DARK = {
  background: '#111418',
  surface: '#1d2025',
  raised: '#21252b',
  text: '#eef1f5',
  secondary: '#c3c9d1',
  muted: '#8e97a2',
  accent: '#6cbcf0',
  accentText: '#6cbcf0',
  onAccent: '#0f1215',
  action: '#eef1f5',
  actionHover: '#d3d9e1',
  onAction: '#12161c',
  danger: '#f48a8a',
  warning: '#e7b86b',
  line: '#eef1f51c',
  lineSoft: '#eef1f512',
  pressed: '#2b3037',
  sidebar: '#1b1e22',
  hover: '#eef1f514',
  active: '#eef1f522',
  selected: '#6cbcf024',
  dangerFill: '#f48a8a20',
  dangerHover: '#f48a8a30',
} as const;

const LIGHT = {
  background: '#ffffff',
  surface: '#f3f5f7',
  raised: '#e9ecf0',
  text: '#12161c',
  secondary: '#3d444e',
  muted: '#5f6772',
  accent: '#1a6aa8',
  accentText: '#1a6aa8',
  onAccent: '#ffffff',
  action: '#12161c',
  actionHover: '#2d343e',
  onAction: '#ffffff',
  danger: '#c43c3c',
  warning: '#9a5b00',
  line: '#12161c17',
  lineSoft: '#12161c0f',
  pressed: '#e0e4e9',
  sidebar: '#f8f9fa',
  hover: '#12161c0d',
  active: '#12161c17',
  selected: '#1a6aa81a',
  dangerFill: '#c43c3c14',
  dangerHover: '#c43c3c22',
} as const;

export interface WorkbenchThemeColors {
  readonly background?: string;
  readonly surface?: string;
  readonly raised?: string;
  readonly text?: string;
  readonly secondary?: string;
  readonly muted?: string;
  readonly accent?: string;
  readonly accentHover?: string;
  readonly accentText?: string;
  readonly onAccent?: string;
  readonly action?: string;
  readonly actionHover?: string;
  readonly onAction?: string;
  readonly danger?: string;
  readonly warning?: string;
  readonly line?: string;
  readonly lineSoft?: string;
  readonly pressed?: string;
  readonly sidebar?: string;
  readonly chrome?: string;
  readonly panel?: string;
  readonly card?: string;
  readonly floating?: string;
}

export interface WorkbenchTheme {
  isDark?(): boolean;
  readonly colors?: WorkbenchThemeColors;
  radius?(n: number): number;
  lineWidth?(): number;
}

let boundTheme: WorkbenchTheme | null = null;

export function bindTheme(theme?: WorkbenchTheme | null): () => void {
  const next = theme ?? null;
  boundTheme = next;
  return () => {
    if (boundTheme === next) boundTheme = null;
  };
}

const isDark = () => {
  if (boundTheme?.isDark) return boundTheme.isDark();
  return platform.idiom === 'terminal' || colorScheme() !== 'light';
};
const palette = () => (isDark() ? DARK : LIGHT);

function withAlpha(color: string, alphaHex: string, fallback: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color + alphaHex;
  if (/^#[0-9a-fA-F]{3}$/.test(color)) {
    const [, r, g, b] = color;
    return `#${r}${r}${g}${g}${b}${b}${alphaHex}`;
  }
  return fallback;
}

export const C = {
  get panel() {
    return boundTheme?.colors?.panel ?? boundTheme?.colors?.background ?? palette().background;
  },
  get chrome() {
    return boundTheme?.colors?.chrome ?? boundTheme?.colors?.sidebar ?? palette().sidebar;
  },
  get card() {
    return boundTheme?.colors?.card ?? (isDark() ? DARK.raised : LIGHT.surface);
  },
  get floating() {
    return boundTheme?.colors?.floating ?? (isDark() ? DARK.surface : LIGHT.background);
  },
  get text() {
    return boundTheme?.colors?.text ?? palette().text;
  },
  get secondary() {
    return boundTheme?.colors?.secondary ?? palette().secondary;
  },
  get muted() {
    return boundTheme?.colors?.muted ?? palette().muted;
  },
  get accent() {
    return boundTheme?.colors?.accent ?? palette().accent;
  },
  get action() {
    return boundTheme?.colors?.action ?? palette().action;
  },
  get actionHover() {
    return boundTheme?.colors?.actionHover ?? palette().actionHover;
  },
  get onAction() {
    return boundTheme?.colors?.onAction ?? palette().onAction;
  },
  get danger() {
    return boundTheme?.colors?.danger ?? palette().danger;
  },
  get warning() {
    return boundTheme?.colors?.warning ?? palette().warning;
  },
  get line() {
    return boundTheme?.colors?.line ?? palette().line;
  },
  get lineSoft() {
    return boundTheme?.colors?.lineSoft ?? palette().lineSoft;
  },
  get hover() {
    return withAlpha(C.text, isDark() ? '14' : '0d', palette().hover);
  },
  get active() {
    return (
      boundTheme?.colors?.pressed ??
      withAlpha(C.text, isDark() ? '22' : '17', palette().active)
    );
  },
  get selected() {
    return withAlpha(C.accent, isDark() ? '24' : '1a', palette().selected);
  },
  get dangerFill() {
    return withAlpha(C.danger, isDark() ? '20' : '14', palette().dangerFill);
  },
  get dangerHover() {
    return withAlpha(C.danger, isDark() ? '30' : '22', palette().dangerHover);
  },
};

export const PILL = 999;
export const radius = (n: number) => (boundTheme?.radius ? boundTheme.radius(n) : n);
export const lineWidth = () => (boundTheme?.lineWidth ? boundTheme.lineWidth() : 1);

export const fontSizes = {
  micro: 10,
  caption: 11,
  small: 12,
  secondary: 13,
  body: 14,
  title: 16,
} as const;

export const fontWeights = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const bodyTextStyle = {
  fontSize: fontSizes.body,
  lineHeight: 20,
  fontWeight: fontWeights.regular,
  color: C.text,
};

export const secondaryTextStyle = {
  fontSize: fontSizes.secondary,
  lineHeight: 18,
  fontWeight: fontWeights.regular,
};

export const captionTextStyle = {
  fontSize: fontSizes.small,
  lineHeight: 16,
  fontWeight: fontWeights.regular,
};

export const sectionHeaderTextStyle = () => ({
  fontSize: fontSizes.small,
  lineHeight: 16,
  fontWeight: fontWeights.regular,
  color: C.muted,
});

export const selectedRowStyle = () => ({
  backgroundColor: C.selected,
});

export const quietFocusStyle = () => ({
  outlineWidth: 2,
  outlineColor: C.accent,
  outlineOffset: -2,
});

export const quickInputStyle = () =>
  ({
    fontSize: fontSizes.title,
    lineHeight: 24,
    padding: 0,
    color: C.text,
    placeholderColor: C.muted,
    backgroundColor: 'transparent',
  }) as const;

export function QuickKeycap(props: { label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: radius(4),
        backgroundColor: C.card,
        borderWidth: lineWidth(),
        borderColor: C.lineSoft,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontSize: fontSizes.caption,
          lineHeight: 16,
          fontWeight: fontWeights.medium,
          color: C.secondary,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function QuietButton(props: {
  accessibilityLabel?: string;
  selected?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
  selectedStyle?: ViewStyle;
  focusVisibleStyle?: ViewStyle;
  onPress(): void;
  children?: JSX.Element | JSX.Element[];
}) {
  return (
    <BaseButton
      accessibilityLabel={props.accessibilityLabel}
      selected={props.selected}
      disabled={props.disabled}
      onPress={props.onPress}
      style={props.style}
      hoverStyle={{ backgroundColor: C.hover }}
      activeStyle={{ backgroundColor: C.active }}
      selectedStyle={props.selectedStyle ?? selectedRowStyle()}
      focusVisibleStyle={props.focusVisibleStyle ?? quietFocusStyle()}
      disabledStyle={{ opacity: 0.45 }}
    >
      {props.children}
    </BaseButton>
  );
}

export function IconButton(props: {
  icon: PanelIconName;
  label: string;
  tooltip?: string;
  compact?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const dim = props.compact ? 28 : 32;
  return (
    <BaseButton
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        width: dim,
        height: dim,
        borderRadius: radius(6),
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: C.hover }}
      activeStyle={{ backgroundColor: C.active }}
      focusVisibleStyle={quietFocusStyle()}
      disabledStyle={{ opacity: 0.4 }}
    >
      <PanelIcon name={props.icon} size={16} color={C.secondary} />
      <If when={Boolean(props.tooltip)}>
        <Tooltip
          style={{
            borderRadius: radius(6),
            paddingHorizontal: 8,
            paddingVertical: 4,
            backgroundColor: C.floating,
            borderWidth: lineWidth(),
            borderColor: C.line,
          }}
        >
          <Text style={{ fontSize: fontSizes.small, lineHeight: 16, color: C.text }}>
            {props.tooltip ?? ''}
          </Text>
        </Tooltip>
      </If>
    </BaseButton>
  );
}

export function ActionButton(props: {
  label: string;
  icon?: PanelIconName;
  tone?: 'default' | 'quiet' | 'primary' | 'danger';
  disabled?: boolean;
  style?: ViewStyle;
  onPress(): void;
}) {
  const tone = () => props.tone ?? 'default';
  const fg = () => {
    switch (tone()) {
      case 'primary':
        return C.onAction;
      case 'danger':
        return C.danger;
      case 'quiet':
        return C.secondary;
      default:
        return C.text;
    }
  };
  const bg = () => {
    switch (tone()) {
      case 'primary':
        return C.action;
      case 'danger':
        return C.dangerFill;
      case 'quiet':
        return 'transparent';
      default:
        return C.card;
    }
  };
  const hoverBg = () => {
    switch (tone()) {
      case 'primary':
        return C.actionHover;
      case 'danger':
        return C.dangerHover;
      default:
        return C.hover;
    }
  };
  const border = () => {
    switch (tone()) {
      case 'primary':
        return C.action;
      case 'danger':
        return C.danger;
      case 'quiet':
        return C.lineSoft;
      default:
        return C.line;
    }
  };

  return (
    <BaseButton
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        height: 28,
        paddingHorizontal: 10,
        borderRadius: radius(7),
        backgroundColor: bg(),
        borderWidth: lineWidth(),
        borderColor: border(),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        ...(props.style ?? {}),
      }}
      hoverStyle={{ backgroundColor: hoverBg() }}
      activeStyle={{ backgroundColor: C.active }}
      focusVisibleStyle={quietFocusStyle()}
      disabledStyle={{ opacity: 0.42 }}
    >
      <If when={props.icon !== undefined}>
        <PanelIcon name={props.icon ?? 'info'} size={13} color={fg()} />
      </If>
      <Text
        style={{
          fontSize: fontSizes.small,
          lineHeight: 16,
          fontWeight: fontWeights.medium,
          color: fg(),
          numberOfLines: 1,
          textOverflow: 'ellipsis',
        }}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function InlineCallout(props: {
  tone: 'info' | 'danger';
  message: string;
  onDismiss?: () => void;
}) {
  const color = () => (props.tone === 'danger' ? C.danger : C.muted);
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: radius(8),
        backgroundColor: props.tone === 'danger' ? C.dangerFill : C.card,
        borderWidth: lineWidth(),
        borderColor: props.tone === 'danger' ? C.danger : C.lineSoft,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <PanelIcon
        name={props.tone === 'danger' ? 'statusError' : 'info'}
        size={14}
        color={color()}
      />
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: fontSizes.small,
          lineHeight: 16,
          color: props.tone === 'danger' ? C.danger : C.text,
        }}
      >
        {props.message}
      </Text>
      <If when={props.onDismiss !== undefined}>
        <IconButton
          compact
          icon="close"
          label="Dismiss"
          onPress={() => props.onDismiss?.()}
        />
      </If>
    </View>
  );
}

export const IPC_CHANNELS = {
  HIDE_WINDOW: 'hide-window',
  SHOW_PALETTE: 'show-palette',
  QUIT_APP: 'quit-app',

  JOIN_CIRCLE: 'join-circle',
  LEAVE_CIRCLE: 'leave-circle',
  SEND_CHAT: 'send-chat',
  SEND_IMAGES: 'send-images',
  UPDATE_PROFILE: 'update-profile',
  SET_PRESENCE_STATUS: 'set-presence-status',
  SET_RELAY_URL: 'set-relay-url',
  GET_STATE: 'get-state',
  SELECT_IMAGES: 'select-images',
  SAVE_CLIPBOARD_IMAGE: 'save-clipboard-image',
  DISCARD_CLIPBOARD_IMAGE: 'discard-clipboard-image',
  GITHUB_LOGOUT: 'github-logout',

  START_GITHUB_LOGIN: 'start-github-login',
  CANCEL_GITHUB_LOGIN: 'cancel-github-login',

  CHECK_FOR_UPDATES: 'check-for-updates',
  INSTALL_UPDATE: 'install-update',
  CONFIRM_INSTALL_UPDATE: 'confirm-install-update',
  CANCEL_INSTALL_UPDATE: 'cancel-install-update',

  GET_LAUNCH_AT_LOGIN: 'get-launch-at-login',
  SET_LAUNCH_AT_LOGIN: 'set-launch-at-login',

  NOTCH_BEGIN_REPLY: 'notch-begin-reply',
  NOTCH_END_REPLY: 'notch-end-reply',
  NOTCH_SET_INTERACTIVE: 'notch-set-interactive',
  NOTCH_EMPTY: 'notch-empty',
  NOTCH_RESIZE: 'notch-resize',
  NOTCH_SET_HOVER_COPY: 'notch-set-hover-copy',
  NOTCH_SET_PREVIEW_ACTIVE: 'notch-set-preview-active',

  FETCH_FULL_IMAGE: 'fetch-full-image',
  OPEN_EXTERNAL_URL: 'open-external-url',

  GET_AUTO_UPDATE_CHECK: 'get-auto-update-check',
  SET_AUTO_UPDATE_CHECK: 'set-auto-update-check',

  GET_PALETTE_HOTKEY: 'get-palette-hotkey',
  SET_PALETTE_HOTKEY: 'set-palette-hotkey',

  GET_LAST_PALETTE_TARGET: 'get-last-palette-target',
  SET_LAST_PALETTE_TARGET: 'set-last-palette-target',

  GET_SHOW_OWN_MESSAGES: 'get-show-own-messages',
  SET_SHOW_OWN_MESSAGES: 'set-show-own-messages',

  GET_DISPLAYS: 'get-displays',
  GET_PREFERRED_DISPLAY: 'get-preferred-display',
  SET_PREFERRED_DISPLAY: 'set-preferred-display',

  SHOW_ABOUT: 'show-about',

  GET_IS_DEV: 'get-is-dev',

  GET_ALLOW_IN_SCREENSHOTS: 'get-allow-in-screenshots',
  SET_ALLOW_IN_SCREENSHOTS: 'set-allow-in-screenshots',
} as const;

export const PUSH_CHANNELS = {
  STATE_UPDATE: 'state-update',
  GITHUB_LOGIN_STATE: 'github-login-state',
  UPDATE_STATE: 'update-state',
  NOTCH_MESSAGE: 'notch-message',
  NOTCH_SHOW: 'notch-show',
  NOTCH_HIDE: 'notch-hide',
  NOTCH_UPDATE: 'notch-update',
  NOTCH_REOPEN: 'notch-reopen',
  NOTCH_COPY_HOVERED: 'notch-copy-hovered',
  RELAY_ERROR: 'relay-error',
  PALETTE_SHOW: 'palette-show',
  PALETTE_HIDE: 'palette-hide',
} as const;

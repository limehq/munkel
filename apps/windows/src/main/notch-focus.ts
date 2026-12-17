type NotchFocusWindow = {
	setFocusable(value: boolean): void;
	show(): void;
	focus(): void;
	blur(): void;
};

export function focusNotchForReply(win: NotchFocusWindow | null): void {
	if (!win) return;
	win.setFocusable(true);
	win.show();
	win.focus();
}

export function unfocusNotchAfterReply(win: NotchFocusWindow | null): void {
	if (!win) return;
	win.blur();
	win.setFocusable(false);
}

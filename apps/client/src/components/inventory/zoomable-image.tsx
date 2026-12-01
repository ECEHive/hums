import {
	ExternalLinkIcon,
	ImageOffIcon,
	Maximize2Icon,
	RotateCwIcon,
	ZoomInIcon,
	ZoomOutIcon,
} from "lucide-react";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** Scale is screen px per image px; (cx, cy) is the image point at the viewport centre. */
type View = { s: number; cx: number; cy: number };

// 8 screen pixels per image pixel is enough to read single-pixel detail.
const MAX_ZOOM = 8;
const BUTTON_ZOOM_STEP = 1.5;
const TAP_SLOP_PX = 6;
const DOUBLE_TAP_MS = 300;
// A swipe counts once it covers this share of the width, or is a quick flick.
const SWIPE_DISTANCE = 0.25;
const FLICK_MIN_PX = 30;
const FLICK_PX_PER_MS = 0.3;
// The placeholder is ~128px; blur it about one of its own pixels so the
// blockiness of the upscale doesn't show.
const THUMBNAIL_SIZE = 128;

type ZoomableImageProps = {
	src: string;
	/** Small, already-cached version shown blurred until `src` loads. */
	placeholderSrc?: string;
	/** Natural size of `src`; needed to lay out the placeholder before it loads. */
	width: number;
	height: number;
	alt: string;
	className?: string;
	/** Touch swipe while not zoomed in: 1 for next (finger moves left), -1 for previous. */
	onSwipe?: (delta: 1 | -1) => void;
	/** Slides the image in on mount, as if arriving from a swipe in this direction. */
	enterDelta?: 1 | -1;
};

export function ZoomableImage({
	src,
	placeholderSrc,
	width,
	height,
	alt,
	className,
	onSwipe,
	enterDelta,
}: ZoomableImageProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	// null means "fit", so the image keeps fitting while the dialog resizes.
	const [view, setView] = useState<View | null>(null);
	const [loaded, setLoaded] = useState(false);
	const [placeholderGone, setPlaceholderGone] = useState(false);
	const [failed, setFailed] = useState(false);
	// Remounts the <img> so "Try again" really refetches.
	const [attempt, setAttempt] = useState(0);

	useLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const observer = new ResizeObserver(([entry]) =>
			setSize({ w: entry.contentRect.width, h: entry.contentRect.height }),
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// Never enlarge past 100% just to fit; small images stay crisp.
	const fit =
		size.w && size.h ? Math.min(1, size.w / width, size.h / height) : 1;
	const maxZoom = Math.max(MAX_ZOOM, fit * 4);

	const clamp = useCallback(
		(v: View): View => {
			const s = Math.min(maxZoom, Math.max(fit, v.s));
			const axis = (c: number, length: number, viewport: number) => {
				if (length * s <= viewport) return length / 2;
				const half = viewport / 2 / s;
				return Math.min(length - half, Math.max(half, c));
			};
			return {
				s,
				cx: axis(v.cx, width, size.w),
				cy: axis(v.cy, height, size.h),
			};
		},
		[fit, maxZoom, width, height, size.w, size.h],
	);

	const current = clamp(view ?? { s: fit, cx: width / 2, cy: height / 2 });
	const currentRef = useRef(current);
	currentRef.current = current;
	const clampRef = useRef(clamp);
	clampRef.current = clamp;
	const fitRef = useRef(fit);
	fitRef.current = fit;

	/** Zooms to `s` keeping the image point under (px, py) — offsets from the viewport centre — in place. */
	const zoomAt = useCallback(
		(s: number, px = 0, py = 0, from = currentRef.current) => {
			const pointX = from.cx + px / from.s;
			const pointY = from.cy + py / from.s;
			const next = clampRef.current({
				s,
				cx: pointX - px / s,
				cy: pointY - py / s,
			});
			setView(next.s <= fitRef.current + 1e-6 ? null : next);
		},
		[],
	);

	const offsetFromCentre = (clientX: number, clientY: number) => {
		const rect = containerRef.current?.getBoundingClientRect();
		if (!rect) return [0, 0] as const;
		return [
			clientX - rect.left - rect.width / 2,
			clientY - rect.top - rect.height / 2,
		] as const;
	};

	const toggleZoom = (px: number, py: number) => {
		const { s } = currentRef.current;
		if (s > fitRef.current * 1.01) setView(null);
		else zoomAt(Math.max(1, fitRef.current * 2.5), px, py);
	};

	// React registers wheel listeners as passive, which can't preventDefault.
	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
			// Trackpad pinch arrives as ctrl+wheel with small deltas.
			const rate = e.ctrlKey ? 0.01 : 0.002;
			const factor = Math.exp(-e.deltaY * lines * rate);
			const [px, py] = offsetFromCentre(e.clientX, e.clientY);
			zoomAt(currentRef.current.s * factor, px, py);
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [zoomAt]);

	const pointers = useRef(new Map<number, { x: number; y: number }>());
	const gesture = useRef<{
		view: View;
		distance: number;
		midX: number;
		midY: number;
	} | null>(null);
	const tap = useRef<{
		x: number;
		y: number;
		t: number;
		moved: boolean;
	} | null>(null);
	const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
	const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
	const [swipeX, setSwipeX] = useState(0);

	const startGesture = () => {
		const pts = [...pointers.current.values()];
		const midX = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
		const midY = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
		const distance =
			pts.length === 2
				? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
				: 0;
		gesture.current = { view: currentRef.current, distance, midX, midY };
	};

	const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
		tap.current =
			pointers.current.size === 1
				? { x: e.clientX, y: e.clientY, t: performance.now(), moved: false }
				: null;
		// A second finger turns the swipe into a pinch.
		swipe.current =
			onSwipe &&
			pointers.current.size === 1 &&
			e.pointerType !== "mouse" &&
			currentRef.current.s <= fitRef.current * 1.01
				? { x: e.clientX, y: e.clientY, t: e.timeStamp }
				: null;
		setSwipeX(0);
		startGesture();
	};

	const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (!pointers.current.has(e.pointerId) || !gesture.current) return;
		pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (
			tap.current &&
			Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) >
				TAP_SLOP_PX
		) {
			tap.current.moved = true;
		}
		if (swipe.current) {
			const dx = e.clientX - swipe.current.x;
			const dy = e.clientY - swipe.current.y;
			if (tap.current?.moved) setSwipeX(dx);
			// Mostly vertical so far, so it isn't a swipe.
			if (Math.abs(dy) > TAP_SLOP_PX && Math.abs(dy) > Math.abs(dx)) {
				swipe.current = null;
				setSwipeX(0);
			}
			return;
		}
		const start = gesture.current;
		const pts = [...pointers.current.values()];
		const midX = pts.reduce((sum, p) => sum + p.x, 0) / pts.length;
		const midY = pts.reduce((sum, p) => sum + p.y, 0) / pts.length;
		const scale =
			pts.length === 2 && start.distance > 0
				? start.view.s *
					(Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) /
						start.distance)
				: start.view.s;
		// Zoom about where the gesture started, then follow the fingers/cursor.
		const [px, py] = offsetFromCentre(start.midX, start.midY);
		const pointX = start.view.cx + px / start.view.s;
		const pointY = start.view.cy + py / start.view.s;
		const [nx, ny] = offsetFromCentre(midX, midY);
		const next = clampRef.current({
			s: scale,
			cx: pointX - nx / scale,
			cy: pointY - ny / scale,
		});
		setView(next.s <= fitRef.current + 1e-6 ? null : next);
	};

	const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
		if (!pointers.current.delete(e.pointerId)) return;
		if (swipe.current) {
			const dx = e.clientX - swipe.current.x;
			const speed = Math.abs(dx) / (e.timeStamp - swipe.current.t);
			swipe.current = null;
			setSwipeX(0);
			if (
				e.type !== "pointercancel" &&
				(Math.abs(dx) > size.w * SWIPE_DISTANCE ||
					(Math.abs(dx) > FLICK_MIN_PX && speed > FLICK_PX_PER_MS))
			) {
				onSwipe?.(dx < 0 ? 1 : -1);
			}
		}
		const t = tap.current;
		if (
			pointers.current.size === 0 &&
			t &&
			!t.moved &&
			performance.now() - t.t < 250
		) {
			const now = performance.now();
			const prev = lastTap.current;
			if (
				prev &&
				now - prev.t < DOUBLE_TAP_MS &&
				Math.hypot(t.x - prev.x, t.y - prev.y) < TAP_SLOP_PX * 4
			) {
				lastTap.current = null;
				const [px, py] = offsetFromCentre(t.x, t.y);
				toggleZoom(px, py);
			} else {
				lastTap.current = { x: t.x, y: t.y, t: now };
			}
		}
		tap.current = null;
		// Lifting one finger of a pinch continues as a pan from here.
		if (pointers.current.size > 0) startGesture();
		else gesture.current = null;
	};

	// Document-level so the keys work wherever focus is in the dialog; the
	// viewer itself isn't a focus stop.
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (
				e.ctrlKey ||
				e.metaKey ||
				e.altKey ||
				target?.closest("input, textarea, select, [contenteditable=true]")
			) {
				return;
			}
			const { s } = currentRef.current;
			if (e.key === "+" || e.key === "=") zoomAt(s * BUTTON_ZOOM_STEP);
			else if (e.key === "-") zoomAt(s / BUTTON_ZOOM_STEP);
			else if (e.key === "0") setView(null);
			else return;
			e.preventDefault();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [zoomAt]);

	const transform = `translate(${size.w / 2 - current.cx * current.s}px, ${
		size.h / 2 - current.cy * current.s
	}px) scale(${current.s})`;
	const imageStyle = {
		width,
		height,
		transform,
		visibility: size.w ? "visible" : "hidden",
	} as const;
	const zoomedIn = current.s > fit * 1.01;

	return (
		<div className={cn("relative overflow-hidden", className)}>
			<div
				ref={containerRef}
				className={cn(
					"absolute inset-0 touch-none select-none",
					zoomedIn ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
				)}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
			>
				<div
					className={cn(
						"absolute inset-0 duration-200",
						swipeX === 0 ? "transition-transform" : "transition-none",
						enterDelta && "motion-safe:animate-in",
						enterDelta === 1 && "slide-in-from-right",
						enterDelta === -1 && "slide-in-from-left",
					)}
					style={{ transform: `translateX(${swipeX}px)` }}
				>
					{placeholderSrc && !placeholderGone && (
						<img
							src={placeholderSrc}
							alt=""
							draggable={false}
							className="absolute top-0 left-0 max-w-none origin-top-left"
							style={{
								...imageStyle,
								filter: `blur(${(Math.max(width, height) / THUMBNAIL_SIZE) * 0.8}px)`,
							}}
						/>
					)}
					{!failed && (
						<img
							key={attempt}
							src={src}
							alt={alt}
							draggable={false}
							decoding="async"
							onLoad={() => setLoaded(true)}
							onError={() => setFailed(true)}
							onTransitionEnd={() => setPlaceholderGone(true)}
							className={cn(
								"absolute top-0 left-0 max-w-none origin-top-left transition-opacity duration-300",
								loaded ? "opacity-100" : "opacity-0",
							)}
							// Smooth when shrinking (avoids shimmer), pixel-exact when enlarging
							// so fine markings stay crisp.
							style={{
								...imageStyle,
								imageRendering: current.s > 1 ? "pixelated" : "auto",
							}}
						/>
					)}
				</div>
			</div>

			{failed && (
				<div className="absolute inset-0 flex items-center justify-center p-4">
					<div className="flex flex-col items-center gap-2 rounded-md bg-background/90 p-4 text-center shadow-sm">
						<ImageOffIcon className="size-8 text-muted-foreground" />
						<span className="text-sm">Couldn't load this image</span>
						<div className="flex gap-2">
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									setFailed(false);
									setLoaded(false);
									setAttempt((n) => n + 1);
								}}
							>
								<RotateCwIcon className="size-4" />
								Try again
							</Button>
							<Button variant="ghost" size="sm" asChild>
								<a href={src} target="_blank" rel="noopener noreferrer">
									<ExternalLinkIcon className="size-4" />
									Open in new tab
								</a>
							</Button>
						</div>
					</div>
				</div>
			)}

			{!loaded && !failed && (
				<Spinner
					className="pointer-events-none absolute top-2 right-2 size-5"
					aria-label="Loading full image"
				/>
			)}

			{!failed && (
				// aria-disabled rather than disabled: a button that disables itself
				// under the cursor drops focus to <body>, outside the dialog.
				<div className="absolute right-2 bottom-2 flex items-center gap-0.5 rounded-md border bg-background/85 p-0.5 shadow-sm backdrop-blur [&_[aria-disabled=true]]:cursor-default [&_[aria-disabled=true]]:opacity-50 [&_[aria-disabled=true]]:hover:bg-transparent">
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						onClick={() => zoomAt(current.s / BUTTON_ZOOM_STEP)}
						aria-disabled={!zoomedIn}
						aria-label="Zoom out"
					>
						<ZoomOutIcon className="size-4" />
					</Button>
					<span
						className="w-12 text-center text-xs tabular-nums"
						aria-live="polite"
					>
						{Math.round(current.s * 100)}%
					</span>
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						onClick={() => zoomAt(current.s * BUTTON_ZOOM_STEP)}
						aria-disabled={current.s >= maxZoom - 1e-6}
						aria-label="Zoom in"
					>
						<ZoomInIcon className="size-4" />
					</Button>
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						onClick={() => setView(null)}
						aria-disabled={!zoomedIn}
						aria-label="Fit to view"
					>
						<Maximize2Icon className="size-4" />
					</Button>
					<Button variant="ghost" size="icon" className="size-8" asChild>
						<a
							href={src}
							target="_blank"
							rel="noopener noreferrer"
							aria-label="Open full size in a new tab"
						>
							<ExternalLinkIcon className="size-4" />
						</a>
					</Button>
				</div>
			)}
		</div>
	);
}

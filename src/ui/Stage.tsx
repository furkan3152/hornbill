import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { Scene, type SceneState } from "../scene/scene.ts";

/** The forest behind everything. What it shows that matters is also written in the page. */
export function Stage({ state, scene, children }: { state: SceneState; scene: RefObject<Scene | null>; children: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const s = new Scene(canvas.current!);
    scene.current = s;
    return () => {
      s.destroy();
      scene.current = null;
    };
  }, [scene]);
  useEffect(() => scene.current?.set(state), [state, scene]);
  return (
    <div className="stage">
      <canvas ref={canvas} aria-hidden="true" />
      {children}
    </div>
  );
}

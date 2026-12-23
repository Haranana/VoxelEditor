import type { Axis } from "../utils";
import { Vector3 } from "../vector/vector3";

// Returns normal of the plane that is build given axis
// on tie returns normal which has lesser angle beetwen itself and given rayDirection
export function getNormalOfPlaneWithAxis(axis: Axis, rayDirection: Vector3): Vector3 {
    const candidates =
        axis === "X"
            ? [new Vector3(0, 1, 0), new Vector3(0, 0, 1)]
            : axis === "Y"
                ? [new Vector3(1, 0, 0), new Vector3(0, 0, 1)]
                : [new Vector3(1, 0, 0), new Vector3(0, 1, 0)];

    return Math.abs(rayDirection.dotProduct(candidates[0])) >
        Math.abs(rayDirection.dotProduct(candidates[1])) ? candidates[0] : candidates[1];
}

export function getNormalFromAxis(axis: Axis, normalDir: "positive"|"negative" = "positive"): Vector3{
    let out = axis === "X"? new Vector3(1,0,0) : axis === "Y"? new Vector3(0,1,0): new Vector3(0,0,1);
    if(normalDir){
        out = out.multByScalar(-1);
    }
    return out;
}
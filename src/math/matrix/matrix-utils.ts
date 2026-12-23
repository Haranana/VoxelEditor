import type { WorldTransform } from "../../render-engine/renderableObjects/renderableObject";
import {type Mat3, Matrix3 } from "../matrix/matrix3";
import {type Mat4, Matrix4 } from "../matrix/matrix4";
import { degreeToRadians, fequal } from "../utils";
import type { Vector2 } from "../vector/vector2";
import {Vector3 } from "../vector/vector3";

export const Matrices3 = {
  ndcProjection2D(width: number, height: number): Matrix3{
    const m: Mat3 = [
      [2/width,0,0],
      [0,-2/height,0],
      [-1,1,1],
    ];
    return new Matrix3(m);
  },

  identity(): Matrix3 {
    const m: Mat3 = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    return new Matrix3(m);
  },

  translation(v: Vector2): Matrix3 {
    const m: Mat3 = [
      [1, 0, v.x],
      [0, 1, v.y],
      [0, 0, 1],
    ];
    return new Matrix3(m);
  },

  scaling(v: Vector2): Matrix3 {
    const m: Mat3 = [
      [v.x, 0, 0],
      [0, v.y, 0],
      [0, 0, 1],
    ];
    return new Matrix3(m);
  },

  rotation(angle: number): Matrix3 {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const m: Mat3 = [
      [c, -s, 0],
      [s,  c, 0],
      [0,  0, 1],
    ];
    return new Matrix3(m);
  },

  shearing(v: Vector2): Matrix3 {
    const m: Mat3 = [
      [1, v.x, 0],
      [v.y, 1, 0],
      [0, 0, 1],
    ];
    return new Matrix3(m);
  },
} as const;


export const Matrices4 = {
  identity(): Matrix4 {
    const m: Mat4 = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  translation(v: Vector3): Matrix4 {
    const m: Mat4 = [
      [1, 0, 0, v.x],
      [0, 1, 0, v.y],
      [0, 0, 1, v.z],
      [0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  getTranslationFromMatrix(m: Matrix4): Vector3{
    return new Vector3(m.get(0,3), m.get(0,3), m.get(0,3));
  }, 

  scaling(v: Vector3): Matrix4 {
    const m: Mat4 = [
      [v.x, 0, 0, 0],
      [0, v.y, 0, 0],
      [0, 0, v.z, 0],
      [0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  getScalingFromMatrix(m: Matrix4): Vector3{
    return new Vector3(m.get(0,0), m.get(1,1), m.get(2,2));
  }, 



  transform(t: WorldTransform){
    const objectTranslation : Matrix4 = Matrices4.translation(t.translation)
    const objectScale : Matrix4 = Matrices4.scaling(t.scale)
    const objectRotation: Matrix4 = Matrices4.rotation(t.rotation.x, t.rotation.y, t.rotation.z)
    return objectTranslation.multMatrix(objectRotation).multMatrix(objectScale);
  },

  getRotationFromMatrix(m: Matrix4): Vector3{
    const y = Math.asin(-m.get(2,0));
    const x = Math.atan2(m.get(2,1) , m.get(2,2))
    const z = Math.atan2(m.get(1,0), m.get(0,0));
    return new Vector3(x,y,z);
  },

    rotation(angleX: number, angleY: number, angleZ: number): Matrix4 {
    return this.rotationZ(angleZ).multMatrix(this.rotationY(angleY)).multMatrix(this.rotationX(angleX));
  },

  rotationX(angle: number): Matrix4 {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const m: Mat4 = [
      [1, 0, 0, 0],
      [0, c, -s, 0],
      [0, s,  c, 0],
      [0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  //workaround for gimbal lock, fix latee
  rotationY(angle: number): Matrix4 {
    if (fequal(angle, Math.PI / 2, 1e-6)) {
        angle = Math.PI / 2 - 1e-5;
    }
    else if (fequal(angle, -Math.PI / 2, 1e-6)) {
        angle = -Math.PI / 2 + 1e-5;
    }

    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const m: Mat4 = [
      [ c, 0, s, 0],
      [ 0, 1, 0, 0],
      [-s, 0, c, 0],
      [ 0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  rotationZ(angle: number): Matrix4 {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const m: Mat4 = [
      [c, -s, 0, 0],
      [s,  c, 0, 0],
      [0,  0, 1, 0],
      [0,  0, 0, 1],
    ];
    return new Matrix4(m);
  },

  Matrix4To3(m4: Matrix4): Matrix3 {
    const m: Mat3 = [
      [m4.get(0, 0), m4.get(0, 1), m4.get(0, 2)],
      [m4.get(1, 0), m4.get(1, 1), m4.get(1, 2)],
      [m4.get(2, 0), m4.get(2, 1), m4.get(2, 2)],
    ];
    return new Matrix3(m);
  },
} as const;


export const PerspectiveMatrices = {
  lightView(eye: Vector3, target: Vector3, up: Vector3): Matrix4 {
   
    const f = target.subVector(eye).normalize();      // forward
    const r = f.crossProduct(up).normalize();         // right
    const u = r.crossProduct(f);                      // up (ortho)

    const m: Mat4 = [
      [ r.x,  r.y,  r.z, -r.dotProduct(eye)],
      [ u.x,  u.y,  u.z, -u.dotProduct(eye)],
      [-f.x, -f.y, -f.z,  f.dotProduct(eye)],
      [ 0,    0,    0,    1],
    ];
    return new Matrix4(m);
  },

  orthogonalProjection(left: number, right: number, bottom: number, top: number, near: number, far: number): Matrix4 {
    
    const m: Mat4 = [
      [2 / (right - left), 0, 0, -(right+left) / (right - left)],
      [0, (-1)*(2 / (top - bottom)), 0, (top+bottom) / (top - bottom)],
      [0, 0, (-1) / (far - near), -(near) / (far - near)],
      [0, 0, 0, 1],
    ];
    return new Matrix4(m);
  },

  PerspectiveProjection(fovY: number, near: number, far: number, screenAscpect: number): Matrix4 {
    const s = 1.0 / Math.tan(fovY * 0.5);
    const m: Mat4 = [
      [s / screenAscpect, 0, 0, 0],
      [0, (-1)*s, 0, 0],
      [0, 0, far / (near - far), (far * near) / (near - far)],
      [0, 0, -1, 0],
    ];
    return new Matrix4(m);
  },
} as const;
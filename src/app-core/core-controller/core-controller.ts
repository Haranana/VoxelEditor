import { Vector3 } from "../../math/vector/vector3.ts";
import { clamp, degreeToRadians, fequal, mod, type Axis } from "../../math/utils.ts";
import { Vector2 } from "../../math/vector/vector2.ts";
import { faceDirectionToVector, getFirstVoxelOnRay, getVoxelsOnRay, marqueeSelectRectangle, vectorToFaceDirection } from "../../voxel-engine/voxel-ray-caster.ts";
import { Matrices3, Matrices4 } from "../../math/matrix/matrix-utils.ts";
import { Vectors } from "../../math/vector/vector-utils.ts";
import { Plane } from "../../math/geometry/plane.ts";
import { Spaces } from "../../math/geometry/space-utils.ts";
import { Ray } from "../../math/geometry/ray.ts";
import { IntersectionTests } from "../../math/geometry/intersection-tests.ts";
import { Scene } from "../scene/scene.ts";
import { Camera, type ProjectionType } from "../scene-objects/camera/camera.ts";
import { getSampleCamera } from "../scene-objects/camera/sample-cameras.ts";
import { getPickingInteractionFromId, pickingInteractionIdToSceneId, type PickingInteraction } from "../picking/picking-interactions.ts";
import type { ColorRGB } from "../colors/color-types.ts";
import { rgbToVector4, vector4ToRgb } from "../colors/color-utils.ts";
import { VoxelObject } from "../scene-objects/voxel/voxel-object.ts";
import type { SceneObject } from "../scene-objects/sceneObject.ts";
import { getBasicSampleVoxelObject, getFlipRotationTestSampleVoxelObject } from "../scene-objects/voxel/sample-voxel-objects.ts";
import { ColorPalette } from "../colors/color-palette.ts";
import type { Vector4 } from "../../math/vector/vector4.ts";
import { generateCylinderVoxelArray, generatePyramidVoxelArray, generateSphereVoxelArray } from "../scene-objects/voxel/voxel-grid-formats-generator.ts";
import { AppCoreEvent } from "../events/event.ts";
import { Renderer } from "../../render-engine/renderer.ts";
import { SceneContextCreator } from "../scene/scene-context-creator.ts";
import { Voxel } from "../../voxel-engine/voxel-types/voxel.ts";
import { getNormalFromAxis, getNormalOfPlaneWithAxis } from "../../math/geometry/plane-utils.ts";
import { Matrix4 } from "../../math/matrix/matrix4.ts";

/*
    CoreController is Responsible for communication from UI to Voxel Engine, Render Engine and Domain
*/

type SelectSession = {
    startCoords: Vector3 | null, //if select session uses screen coordinates then ignore z parameter
    endCoords: Vector3 | null,
}

type VoxelsMoveSession = {
    beg: Vector2 | null, //in screen space!
    end: Vector2 | null,
    moveDirection: "X" | "Y" | "Z" | null,
    currentDelta: Vector3;
}

type CameraMoveSession = {
    lastX: number | null,
    lastY: number | null,
    deltaX: number,
    deltaY: number,
}

export type EditorView = "object" | "scene" | "render"

export type SelectMode = 
| "Voxel"
| "Cube"
| "Face"
| "Color"
| "Connected"
| "Marquee"

export type EditMode = 
| "Add"
| "Paint"
| "Remove"
| "Move"
| "Select"
| "PickColor"

export const selectToEditCompatibility = new Map<SelectMode, Set<EditMode>>([
    ["Voxel", new Set(["Add", "Paint", "Remove", "Move", "Select", "PickColor"])],
    ["Face", new Set(["Add", "Paint", "Remove", "Move", "Select"])],
    ["Cube", new Set(["Add", "Paint", "Remove", "Move", "Select"])],
    ["Color", new Set(["Paint", "Remove", "Move", "Select"])],
    ["Connected", new Set(["Paint", "Remove", "Move", "Select"])],
    ["Marquee", new Set(["Paint", "Remove", "Move", "Select"])],
]);

export const editToSelectCompatibility = new Map<EditMode, Set<SelectMode>>([
    ["Add", new Set(["Voxel", "Face", "Cube"])],
    ["Paint", new Set(["Voxel", "Face", "Cube", "Color", "Connected", "Marquee"])],
    ["Remove", new Set(["Voxel", "Face", "Cube", "Color", "Connected", "Marquee"])],
    ["Move", new Set(["Voxel", "Face", "Cube", "Color", "Connected", "Marquee"])],
    ["Select", new Set(["Voxel", "Face", "Cube", "Color", "Connected", "Marquee"])],
    ["PickColor", new Set(["Voxel"])],
]);

export class CoreController{

    selectMode: SelectMode  = "Voxel";
    editMode: EditMode  = "Add";
    scene: Scene | null = null;
    renderer: Renderer | null = null;
    canvas: HTMLCanvasElement | null = null;
    editorView: EditorView = "object";
    
    readIdTexture: ((p: Vector2)=>Promise<(number|undefined)>) | null = null;
    initialized: boolean = false;

    #objectMoveSession: ObjectTransformMoveSession = new ObjectTransformMoveSession();
    #objectScaleSession: ObjectTransformResizeSession = new ObjectTransformResizeSession();
    #objectRotateSession: ObjectTransformRotateSession = new ObjectTransformRotateSession();
    
    constructor(){}

    async init(canvas: HTMLCanvasElement){
        this.canvas = canvas;
        const observer = new ResizeObserver(() => {
            this.renderScene();
        });
        observer.observe(canvas);              

        this.#startCameraMoveAnimationLoop();
        this.scene = this.#initScene();
        this.renderer = await this.#initRenderer(canvas);
        this.readIdTexture = this.renderer.readIdPixel.bind(this.renderer);
        this.initialized = true;

        this.#controllerInitializedEvent.emit();
        this.renderScene();
    }

    async #initRenderer(canvas: HTMLCanvasElement): Promise<Renderer>{
        const renderer = new Renderer();
        await renderer.init(canvas);
        return renderer;
    }

    #initScene(): Scene{        
        const scene = new Scene();
        const obj: VoxelObject = getFlipRotationTestSampleVoxelObject("SampleObject")     
        scene.addObject(obj);
        scene.addObject(getSampleCamera("MainCamera"));
        return scene;
    }

    #controllerInitializedEvent: AppCoreEvent<void> = new AppCoreEvent<void>()
    subscribeControllerInitializedEvent(listener: ()=>void){
        this.#controllerInitializedEvent.subscribe(listener);
    }


    renderSceneOrdered: boolean = false;
    renderScene() {
        if (this.renderSceneOrdered || !this.initialized) {
            return;
        }

        this.renderSceneOrdered = true;

        requestAnimationFrame(() => {
            try {
                const scene = this.scene!;
                const resolution = new Vector2(
                    this.canvas!.width,
                    this.canvas!.height
                );

                const renderContext =
                    SceneContextCreator.createRenderContext(scene, resolution, this.editorView);

                const sceneRenderableObjects =
                    SceneContextCreator.collectRenderableObject(scene, resolution, this.editorView);

                if (!renderContext || !sceneRenderableObjects) {
                    return;
                }

                this.renderer!.renderScene(
                    sceneRenderableObjects,
                    renderContext
                );
            } finally {
                this.renderSceneOrdered = false;
            }
        });
    }

    // active object

    sceneHasActiveObject(): boolean|undefined{
        if(!this.initialized || !this.scene){
            return undefined;
        }
        if(!this.scene.getActiveVoxelObject()){
            return false;
        }
        return true;
    }

    //object transform

    readonly translationMin: number = -10000;
    readonly translationMax: number = 10000;

    readonly scaleMin: number = 0.1;
    readonly scaleMax: number = 10;

    readonly rotationMinRadians: number = 0;
    readonly rotationMaxRadians: number = Math.PI * 2;
    readonly rotationMinDegrees: number = 0;
    readonly rotationMaxDegrees: number = 360;

    loadActiveObjectDefaultTransform(): boolean{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return false;
        }

        const obj = this.scene.getActiveVoxelObject()!;
        const defaultTranslation = new Vector3(0,0,0);
        const defaultRotation = new Vector3(0,0,0);
        const defaultScale = new Vector3(1,1,1);
        obj.setTransformTranslation(defaultTranslation);
        obj.setTransformRotation(defaultRotation);
        obj.setTransformScale(defaultScale);

        this.renderScene();
        return true;
    }


    getActiveObjectTranslation(): Vector3|undefined{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
        return undefined;
        }
        return this.scene.getActiveVoxelObject()!.getTransformTranslation();
        
    }
    
    addTranslateToActiveObject(t: Vector3): boolean{
         if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return false;
         }
         const vo = this.scene.getActiveVoxelObject()!;
         vo.setTransformTranslation( vo.getTransformTranslation().addVector(t));

         this.renderScene();
         return true;
    }

    setTranslateToActiveObject(t:Vector3): boolean{
         if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return false;
         }
         const vo = this.scene.getActiveVoxelObject()!;
         vo.setTransformTranslation(t);
         this.renderScene();
         return true;
    }

    getActiveObjectScale(): Vector3|undefined{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
        return undefined;
        }
        return this.scene.getActiveVoxelObject()!.getTransformScale();
    }    

    addScaleToActiveObject(s: Vector3): boolean{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
        return false;
        }
        const vo = this.scene.getActiveVoxelObject()!;
        const clampedScale = vo.getTransformScale().addVector(s);
        clampedScale.x = clamp({value: clampedScale.x , min: this.scaleMin, max: this.scaleMax});
        clampedScale.y = clamp({value: clampedScale.y , min: this.scaleMin, max: this.scaleMax});
        clampedScale.z = clamp({value: clampedScale.z , min: this.scaleMin, max: this.scaleMax});
        vo.setTransformScale(clampedScale);
        this.renderScene();
        return true;
    }

    setScaleToActiveObject(s:Vector3): boolean{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
        return false;
        }
        const vo = this.scene.getActiveVoxelObject()!;
        const clampedScale = s;
        clampedScale.x = clamp({value: clampedScale.x , min: this.scaleMin, max: this.scaleMax});
        clampedScale.y = clamp({value: clampedScale.y , min: this.scaleMin, max: this.scaleMax});
        clampedScale.z = clamp({value: clampedScale.z , min: this.scaleMin, max: this.scaleMax});
        vo.setTransformScale(clampedScale);
        this.renderScene();
        return true;
    }    

    //in radians
    getActiveObjectRotation(): Vector3|undefined{
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
        return undefined;
        }
        return this.scene.getActiveVoxelObject()!.getTransformRotation();
    }    

    addRotationToActiveObject(r: Vector3): boolean{
         if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return false;
         }
         const vo = this.scene.getActiveVoxelObject()!;
         const clampedRotation = vo.getTransformRotation().addVector(r);
         clampedRotation.x = mod(clampedRotation.x, Math.PI * 2);
         clampedRotation.y = mod(clampedRotation.y, Math.PI * 2);
         clampedRotation.z = mod(clampedRotation.z, Math.PI * 2);
         vo.setTransformRotation(clampedRotation)
         this.renderScene();
         return true;
    }

    setRotationToActiveObject(r: Vector3){
         if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return false;
         }
         r.x = mod(r.x, Math.PI * 2);
         r.y = mod(r.y, Math.PI * 2);
         r.z = mod(r.z, Math.PI * 2);
         const vo = this.scene.getActiveVoxelObject()!;
         vo.setTransformRotation(r);
         
         this.renderScene();
         return true;
    }

    //Camera properties handling
    pressedKeys : Set<string> = new Set();
    registerKeyDown(e: KeyboardEvent){
        this.pressedKeys.add(e.key.toLowerCase());
    }

    registerKeyUp(e: KeyboardEvent){
        this.pressedKeys.delete(e.key.toLowerCase());
    }

    cameraMoveSession: CameraMoveSession = {
        lastX : null,
        lastY : null,
        deltaX: 0,
        deltaY: 0,
    };
    animationFrameId: number | null = null;
    lastTime: number | null = null;
    readonly cameraFovYMinValue = degreeToRadians(1);
    readonly cameraFovYMaxValue = degreeToRadians(179);

    readonly cameraNearMinValue = 0.001;
    readonly cameraNearMaxValue = 1000;

    readonly cameraFarMinValue = 0.002;
    readonly cameraFarMaxValue = 100000;

    readonly cameraDistanceMinValue = 0;
    readonly cameraDistanceMaxValue = 10000;

    readonly cameraPitchMinValue = degreeToRadians(-89);
    readonly cameraPitchMaxValue = degreeToRadians(89);
    readonly cameraYawMinValue = degreeToRadians(0);
    readonly cameraYawMaxValue = degreeToRadians(360);

    readonly mouseWheelSensitivity = 0.25;
    
    onCameraModified : (()=>void) | null = null; //not sure whats that supposed to do, dont remember

    sceneHasActiveCamera(): undefined|boolean{
        if(!this.initialized || !this.scene){
            return undefined;
        }
        if(!this.scene.getActiveCamera()){
            return false;
        }
        return true;
    }

    #startCameraMoveAnimationLoop() {
    const cameraMoveAnimationLoop = (time: number) => {
        if (this.initialized && this.scene && this.scene.getActiveCamera()) {
            const scene = this.scene!;
            const camera = scene.getActiveCamera();

            if (camera) {
                const pitchChangeRate = Math.PI / 2;
                const yawChangeRate = Math.PI / 2;
                const pitchLimit = this.cameraPitchMaxValue;

                const last = this.lastTime ?? time;
                const deltaTime = (time - last) / 1000;
                this.lastTime = time;

                let cameraModified = false;

                if (this.pressedKeys.has("w")) {
                    camera.pitch = clamp({
                        value: camera.pitch + pitchChangeRate * deltaTime,
                        min: -pitchLimit,
                        max: pitchLimit
                    });
                    cameraModified = true;
                }

                if (this.pressedKeys.has("s")) {
                    camera.pitch = clamp({
                        value: camera.pitch - pitchChangeRate * deltaTime,
                        min: -pitchLimit,
                        max: pitchLimit
                    });
                    cameraModified = true;
                }

                if (this.pressedKeys.has("a")) {
                    camera.yaw += yawChangeRate * deltaTime;
                    cameraModified = true;
                }

                if (this.pressedKeys.has("d")) {
                    camera.yaw -= yawChangeRate * deltaTime;
                    cameraModified = true;
                }

                const mouseSensitivity = degreeToRadians(0.5);
                const dx = this.cameraMoveSession.deltaX;
                const dy = this.cameraMoveSession.deltaY;

                if (dx !== 0 || dy !== 0) {
                    this.addCameraYaw( -1.0 * dx * mouseSensitivity);
                    this.addCameraPitch( -1.0 * dy * mouseSensitivity);

                    /*
                    camera.pitch = clamp({
                        value: camera.pitch,
                        min: -pitchLimit,
                        max: pitchLimit
                    });*/

                    this.cameraMoveSession.deltaX = 0;
                    this.cameraMoveSession.deltaY = 0;

                    cameraModified = true;
                }

                if (cameraModified) {
                    if (this.onCameraModified != null) this.onCameraModified();
                    this.renderScene!();
                }
            }
        }

        this.animationFrameId = requestAnimationFrame(cameraMoveAnimationLoop);
    };

    this.animationFrameId = requestAnimationFrame(cameraMoveAnimationLoop);
}

    hasCameraMoveSessionStarted(){
        return this.cameraMoveSession.lastX != null && this.cameraMoveSession.lastY != null;
    }

    startCameraMoveSession(clickPos: Vector2){        
        this.cameraMoveSession.lastX = clickPos.x;
        this.cameraMoveSession.lastY = clickPos.y;
    }

    updateCameraMoveSession(clickPos: Vector2){
        if(!this.hasCameraMoveSessionStarted()) return;
        
        
        const dx = clickPos.x - this.cameraMoveSession.lastX!;
        const dy = clickPos.y - this.cameraMoveSession.lastY!;

        if(dx!==0 || dy!==0) {
            this.cameraMoveSession.deltaX += dx;
            this.cameraMoveSession.deltaY += dy;

            this.cameraMoveSession.lastX = clickPos.x;
            this.cameraMoveSession.lastY = clickPos.y;
        }
    }

    endCameraMoveSession(){
        this.cameraMoveSession = {lastX: null,
            lastY: null,
            deltaX: 0,
            deltaY: 0,
        };
    }

    stopCameraMoveAnimationLoop(){
        if(this.animationFrameId!=null){
            cancelAnimationFrame(this.animationFrameId);
        }
    }

    centerCameraAtPositiveX(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(0.0);
        const yaw = degreeToRadians(270.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;  
    }

    centerCameraAtPositiveY(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(-89.9);
        const yaw = degreeToRadians(0.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;          
    }
    
    centerCameraAtPositiveZ(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(0.0);
        const yaw = degreeToRadians(180.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;          
    }
    
    centerCameraAtNegativeX(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(0.0);
        const yaw = degreeToRadians(90.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;          
    }
    
    centerCameraAtNegativeY(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(89.9);
        const yaw = degreeToRadians(0.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;          
    }
    
    centerCameraAtNegativeZ(): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return false;

        const pitch = degreeToRadians(0.0);
        const yaw = degreeToRadians(0.0);
        this.setCameraPitch(pitch);      
        this.setCameraYaw(yaw);
        this.renderScene!();
        
        return true;          
    }    

    setCameraFovY(newVal: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;
        const v = clamp({ value: newVal, min: this.cameraFovYMinValue, max: this.cameraFovYMaxValue });

        if (v !== camera.fovY) {
            camera.fovY = v;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraFovY(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;
        this.setCameraFovY(camera.fovY + delta);
    }


    setCameraNear(newVal: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const near = clamp({ value: newVal, min: this.cameraNearMinValue, max: this.cameraNearMaxValue });
        const far = clamp({
            value: near >= camera.far ? near + 0.001 : camera.far,
            min: this.cameraFarMinValue,
            max: this.cameraFarMaxValue,
        });

        const changed = near !== camera.near || far !== camera.far;

        camera.near = near;
        camera.far = far;

        if (changed) {
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraNear(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;        
        this.setCameraNear(camera.near + delta);
    }

    setCameraFar(newVal: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const far = clamp({ value: newVal, min: this.cameraFarMinValue, max: this.cameraFarMaxValue });
        const near = clamp({
            value: far <= camera.near ? Math.max(this.cameraNearMinValue, far - 0.001) : camera.near,
            min: this.cameraNearMinValue,
            max: this.cameraNearMaxValue,
        });

        const changed = near !== camera.near || far !== camera.far;

        camera.near = near;
        camera.far = far;

        if (changed){
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraFar(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;        
        this.setCameraFar(camera.far + delta);
    }

    setCameraDistance(value: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const v = clamp({ value, min: this.cameraDistanceMinValue, max: this.cameraDistanceMaxValue });

        if (v !== camera.distance) {
            camera.distance = v;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraDistance(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;        
        this.setCameraDistance(camera.distance + delta);
    }

    setCameraDistanceByWheel(mouseDeltaY: number){
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const value =  Math.max(0.1, camera.distance + mouseDeltaY * this.mouseWheelSensitivity);
        const v = clamp({ value, min: this.cameraDistanceMinValue, max: this.cameraDistanceMaxValue });

        if (v !== camera.distance) {
            camera.distance = v;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    setCameraProjectionType(value: ProjectionType){
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        if(value!==camera.projectionType){
            camera.projectionType = value;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    setCameraPitch(value: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const v = clamp({ value, min: this.cameraPitchMinValue, max: this.cameraPitchMaxValue });
        
        if (v !== camera.pitch) {
            camera.pitch = v;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraPitch(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        this.setCameraPitch(camera.pitch + delta);
    }

    setCameraYaw(value: number) {
        
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const v = mod(value, 2*Math.PI);

        if (v !== camera.yaw) {
            camera.yaw = v;
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    addCameraYaw(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        this.setCameraYaw(camera.yaw + delta);
    }

    setCameraTarget(x: number, y: number, z: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        if (camera.target.x !== x || camera.target.y !== y || camera.target.z !== z) {
            camera.target = new Vector3(x, y, z);
            if(this.onCameraModified!=null) this.onCameraModified();
            this.renderScene!();
        }
    }

    setCameraTargetX(x: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const t = camera.target;
        this.setCameraTarget(x, t.y, t.z);
    }

    setCameraTargetY(y: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const t = camera.target;
        this.setCameraTarget(t.x, y, t.z);
    }

    setCameraTargetZ(z: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        const t = camera.target;
        this.setCameraTarget(t.x, t.y, z);
    }

    addCameraTargetX(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        this.setCameraTargetX(camera.target.x + delta);
    }

    addCameraTargetY(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        this.setCameraTargetY(camera.target.y + delta);
    }

    addCameraTargetZ(delta: number) {
        if(!this.initialized) return;
        const scene = this.scene!;
        const camera = scene.getActiveCamera();
        if(!camera) return;

        this.setCameraTargetZ(camera.target.z + delta);
    }

    getCameraTarget(): Vector3 | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.target.copy();
    }

    getCameraProjectionType(): ProjectionType | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.projectionType;
    }    

    getCameraFovY(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.fovY;
    }        

    getCameraNear(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.near;
    }   
    
    getCameraFar(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.far;
    }    

    getCameraDistance(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.distance;
    }   

    getCameraPitch(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.pitch;
    }   
    
    getCameraYaw(): number | null{
        if(!this.initialized || !this.scene) return null;
        const camera = this.scene.getActiveCamera(); 
        if(!camera) return null;
        return camera.yaw;
    }       

    loadCameraDefaultParameters(): boolean{
        if(!this.initialized || !this.scene) return false;
        let camera = this.scene.getActiveCamera(); 
        if(!camera) return false;

        const newCamera = getSampleCamera(camera.name);        
        camera.load(newCamera);
        this.renderScene!();
        return true;
    }
    //Select and Edit component

    selectAllVoxels(){
        if(!this.initialized || !this.scene) return;
        const activeVo = this.scene.getActiveVoxelObject();
        if(!activeVo) return;

        activeVo.resetSelectedArea('static');
        const selectedAreaChanged = activeVo.selectVoxelsByFunction("static", ()=>{
            return true
        });

        if(selectedAreaChanged) {
            this.renderScene!();
        }        
    }

    selectNoneVoxels(){
        if(!this.initialized || !this.scene) return;
        const activeVo = this.scene.getActiveVoxelObject();
        if(!activeVo) return;

        const selectedAreaChanged = activeVo.resetSelectedArea("static");

        if(selectedAreaChanged) {
            this.renderScene!();
        }          
    }

    selectEmptyVoxels(){
        if(!this.initialized || !this.scene) return;
        const activeVo = this.scene.getActiveVoxelObject();
        if(!activeVo) return;

        const selectedAreaChanged = activeVo.selectVoxelsByFunction("static", (v)=>{
            return v===null
        });

        if(selectedAreaChanged) {
            this.renderScene!();
        }       
    }

    selectNonEmptyVoxels(){
        if(!this.initialized || !this.scene) return;
        const activeVo = this.scene.getActiveVoxelObject();
        if(!activeVo) return;

        const selectedAreaChanged = activeVo.selectVoxelsByFunction("static", (v)=>{
            return v!==null
        });
        if(selectedAreaChanged) {
            this.renderScene!();
        }               
    }

    selectSession: SelectSession = {
        startCoords: null,
        endCoords: null,
    }

    hasSelectSessionStarted(){
        return this.selectSession.startCoords!=null;
    }

    resetSelectSession(){
        if(!this.initialized) return;
        const selectedObject = this.scene!.getActiveVoxelObject();
        if(!selectedObject) return;

        const selectAreaModified = selectedObject.resetSelectedArea("dynamic");
        this.selectSession = {
            startCoords: null,
            endCoords: null,
        }

        if(selectAreaModified){
            this.renderScene!();
        }
    }

    //move session
    voxelsMoveSession: VoxelsMoveSession = {
        beg: null,
        end: null,
        moveDirection: null,
        currentDelta: new Vector3(0,0,0),
    };

    hasVoxelsMoveSessionStarted(){
        return this.voxelsMoveSession.beg!==null;
    }

    //calculates distance (in Voxels of currently active voxel object) between two screen space points alongside chosen axis
    //used for moving selected voxels - uses selected voxels Bbox for creating plane
    getMoveSessionDelta(canvasSize: Vector2, begSs: Vector2, endSs: Vector2, axis: "X" | "Y" | "Z"): Vector3{        
        let out: Vector3 = new Vector3(0,0,0);
                
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject() 
            || !this.scene.getActiveCamera() || !this.hasVoxelsMoveSessionStarted()){
            console.log(`[getMoveSessionDelta] move vector: GENERAL ERROR`);
            return out;        
        }        
        const camera = this.scene.getActiveCamera()!;        
        const object = this.scene.getActiveVoxelObject()!;
        const selectedAreaMiddleGrid = object.getSelectedAreaBoundingBoxCenter('static');
        //no voxels selected
        if(!selectedAreaMiddleGrid){
            console.log(`[getMoveSessionDelta] move vector: ERROR no voxels selected`);
            return out;
        }
        
        const selectedAreaMiddleMs = object.GridPosToModel(selectedAreaMiddleGrid);

        const projection = camera.getProjectionMatrix(canvasSize);
        const view = camera.getCameraView();
        const transform = Matrices4.transform(object.getTransform());

        const sessionBegRayBeg: Vector3  = Spaces.screenToModel(begSs, canvasSize, 0,1, projection, view, transform)
        const sessionBegRayEnd: Vector3  = Spaces.screenToModel(begSs, canvasSize, 1,1, projection, view, transform)
        const sessionBegRayDir: Vector3  = sessionBegRayEnd.subVector(sessionBegRayBeg);
        const sessionBegRay: Ray = new Ray(sessionBegRayBeg, sessionBegRayDir);

        const sessionEndRayBeg: Vector3  = Spaces.screenToModel(endSs, canvasSize, 0,1, projection, view, transform)
        const sessionEndRayEnd: Vector3  = Spaces.screenToModel(endSs, canvasSize, 1,1, projection, view, transform)
        const sessionEndRayDir: Vector3  = sessionEndRayEnd.subVector(sessionEndRayBeg);
        const sessionEndRay: Ray = new Ray(sessionEndRayBeg, sessionEndRayDir);        

        const moveAxisPlaneNormal: Vector3 = getNormalOfPlaneWithAxis(axis, sessionBegRayDir);

        const moveAxisPlane = new Plane(moveAxisPlaneNormal, selectedAreaMiddleMs);

        const begMs = IntersectionTests.planeRayIntersection(sessionBegRay, moveAxisPlane);
        const endMs = IntersectionTests.planeRayIntersection(sessionEndRay, moveAxisPlane);

        // This should never happen but safeguard if any ray is parallel to move axis  plane
        if(!begMs || !endMs){
            console.log(`[getMoveSessionDelta] move vector: ERROR - safeguard: begMS|endMS: ${begMs}|${endMs}`)   
            return out;
        }

        const begToEndMsVector = endMs.subVector(begMs);
        const voxelSize = object.getVoxelSize();
        out = new Vector3(Math.round(begToEndMsVector.x / voxelSize.x),
                            Math.round(begToEndMsVector.y / voxelSize.y),
                            Math.round(begToEndMsVector.z / voxelSize.z)
                        );
        
        return out;
    }

    //returns distance (in Model space of given object) beetwen two scree space points alongside chosen axis    
    #getDistanceBeetwenScreenPoints(begSs: Vector2, endSs: Vector2, object: VoxelObject, axis: Axis, canvasSize: Vector2 ): Vector3{
        
        let errorOut: Vector3 = new Vector3(0,0,0);
        const camera = this.scene?.getActiveCamera();
        if(!this.initialized || !camera){
            console.error(`Couldn't calculate distance beetwen screen points - scene is not properly initialized`)
            return errorOut;
        }

        const objectBBoxCenter = object.getBoundingBoxCenter();
        
        const projection = camera.getProjectionMatrix(canvasSize);
        const view = camera.getCameraView();
        const transform = Matrices4.transform(object.getTransform());

        const sessionBegRayBeg: Vector3  = Spaces.screenToModel(begSs, canvasSize, 0,1, projection, view, transform)
        const sessionBegRayEnd: Vector3  = Spaces.screenToModel(begSs, canvasSize, 1,1, projection, view, transform)
        const sessionBegRayDir: Vector3  = sessionBegRayEnd.subVector(sessionBegRayBeg);
        const sessionBegRay: Ray = new Ray(sessionBegRayBeg, sessionBegRayDir);

        const sessionEndRayBeg: Vector3  = Spaces.screenToModel(endSs, canvasSize, 0,1, projection, view, transform)
        const sessionEndRayEnd: Vector3  = Spaces.screenToModel(endSs, canvasSize, 1,1, projection, view, transform)
        const sessionEndRayDir: Vector3  = sessionEndRayEnd.subVector(sessionEndRayBeg);
        const sessionEndRay: Ray = new Ray(sessionEndRayBeg, sessionEndRayDir);        

        const moveAxisPlaneNormal: Vector3 = getNormalOfPlaneWithAxis(axis, sessionBegRayDir);
        const moveAxisPlane = new Plane(moveAxisPlaneNormal, objectBBoxCenter);

        const begMs = IntersectionTests.planeRayIntersection(sessionBegRay, moveAxisPlane);
        const endMs = IntersectionTests.planeRayIntersection(sessionEndRay, moveAxisPlane);

        // This should never happen but safeguard if any ray is parallel to move axis  plane
        if(!begMs || !endMs){
            console.error(`Couldn't calculate distance beetwen points - ray is parralel to the plane`)   
            return errorOut;
        }

        const begToEndMsVector = endMs.subVector(begMs);
        return begToEndMsVector;
    }

    finalizeVoxelsMove(){
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()) {
            return
        }

        const activeVo = this.scene.getActiveVoxelObject()!;
        activeVo.copyGhostVoxelsToGrid();
        activeVo.clearGhostVoxels();
    }

    endVoxelsMoveSession(){       
        this.voxelsMoveSession = {
            beg: null,
            end: null,
            moveDirection: null,
            currentDelta: new Vector3(0,0,0),
        }
    }

    updateVoxelsMoveSession(pointerPos: Vector2, canvasSize: Vector2){
        if(!this.hasVoxelsMoveSessionStarted() || !this.initialized || !this.scene || !this.scene.getActiveVoxelObject()){
            return;
        }
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject()!;

        const currentDelta = this.getMoveSessionDelta(canvasSize, this.voxelsMoveSession.beg!, pointerPos, this.voxelsMoveSession.moveDirection!
        );
        const delta = currentDelta.subVector(
            this.voxelsMoveSession.currentDelta
        );

        let moved = voxelObject.moveGhostVoxels(delta, this.voxelsMoveSession.moveDirection!);
        voxelObject.moveSelectedArea('static' ,delta, this.voxelsMoveSession.moveDirection!);
        if(moved){
                this.voxelsMoveSession.currentDelta = currentDelta;    
        }
    }

    startVoxelsMoveSession(clickPos: Vector2, moveDirection: "X"|"Y"|"Z"){
        if(!this.initialized || !this.scene || !this.scene.getActiveVoxelObject()) {
            return
        }
        this.voxelsMoveSession.beg = clickPos;
        this.voxelsMoveSession.end = clickPos;
        this.voxelsMoveSession.moveDirection = moveDirection;  
        this.voxelsMoveSession.currentDelta = new Vector3(0,0,0);                  
        
        const activeVo = this.scene.getActiveVoxelObject()!;
        activeVo.clearGhostVoxels();        
        activeVo.copySelectedAreaToGhostVoxels('static');
        const removed = activeVo.modifySelectedVoxelsByFunction('static', ()=>null);
        return removed;
    }

    // returns true if any detected any picking interactions that can be handled
    // false otherwise
    async handleEditorViewCanvasPickingInteraction(pickingInteraction: PickingInteraction, clickPos: Vector2){
        if(pickingInteraction==='CameraGizmoPosX'){
            this.centerCameraAtPositiveX();
            return true;
        }else if(pickingInteraction==='CameraGizmoNegX'){
            this.centerCameraAtNegativeX();
            return true;
        }else if(pickingInteraction==='CameraGizmoPosY'){
            this.centerCameraAtPositiveY();
            return true;
        }else if(pickingInteraction==='CameraGizmoNegY'){
            this.centerCameraAtNegativeY();
            return true;
        }else if(pickingInteraction==='CameraGizmoPosZ'){
            this.centerCameraAtPositiveZ();
            return true;
        }else if(pickingInteraction==='CameraGizmoNegZ'){
            this.centerCameraAtNegativeZ();
            return true;
        }else if(pickingInteraction==='MoveGizmoX'){
            this.startVoxelsMoveSession(clickPos, "X");
            return true;      
        }else if(pickingInteraction==='MoveGizmoY'){
            this.startVoxelsMoveSession(clickPos, "Y");
            return true;    
        }else if(pickingInteraction==='MoveGizmoZ'){
            this.startVoxelsMoveSession(clickPos, "Z");
            return true;    
        }else{
            return false;
        }
    }

async #onPointerDownObjectView(
    pointerPos: Vector2,
    canvasSize: Vector2,
    scene: Scene,
    camera: Camera
) {
    const voxelObject = scene.getActiveVoxelObject();
    if (!voxelObject) return;

    this.finalizeVoxelsMove();

    //Picking has priority over voxel raycasting
    const pickingInteractionId = await this.readIdTexture!(pointerPos);
    if (pickingInteractionId) {
        const pickingInteraction = getPickingInteractionFromId(pickingInteractionId);
        let pickingInteractionRecognized: boolean = false;
        if (pickingInteraction) {
            pickingInteractionRecognized = await this.handleEditorViewCanvasPickingInteraction(
                pickingInteraction,
                pointerPos
            );
            this.resetSelectSession();
            voxelObject.resetSelectedArea("dynamic");
        }
        if(pickingInteractionRecognized){
            return;
        }
    }

    const isBrush =
        this.editMode === "Add" ||
        this.editMode === "Paint" ||
        this.editMode === "Remove";

    const isSelect =
        this.editMode === "Select" ||
        this.editMode === "Move";

    const lastEmpty = this.editMode === "Add";

    const rayCastResults = getFirstVoxelOnRay(
        camera,
        pointerPos,
        voxelObject,
        canvasSize,
        Matrices4.transform(voxelObject.getTransform()),
        camera.getProjectionMatrix(canvasSize),
        camera.getCameraView(),
        lastEmpty,
        true
    );

    if (!rayCastResults){
        return;
    }
    
    const hitVoxel = rayCastResults.voxelCoords;
    const hitDirection = rayCastResults.hitDirection;
    if (!voxelObject.voxelExists(hitVoxel)) return;

    //assumes that object view has default object transform
    const mvp = camera
        .getProjectionMatrix(canvasSize)
        .multMatrix(Matrices4.identity())
        .multMatrix(camera.getCameraView());

    const isAreaSelection =
        this.selectMode === "Cube" ||
        this.selectMode === "Marquee";


    // select or move
    if (isSelect) {
        voxelObject.resetSelectedArea("static");
        voxelObject.resetSelectedArea("dynamic");

        if (isAreaSelection) {
            this.resetSelectSession();

            if (this.selectMode === "Cube") {
                this.selectSession.startCoords = hitVoxel.copy();

                voxelObject.selectVoxel("dynamic", hitVoxel);
            } else {
                this.selectSession.startCoords = new Vector3(
                    pointerPos.x,
                    pointerPos.y,
                    0
                );

                voxelObject.selectVoxelsByArray(
                    "dynamic",
                    getVoxelsOnRay(
                        pointerPos,
                        voxelObject,
                        canvasSize,
                        mvp,
                        true
                    )
                );
            }
        } else {
            if (this.selectMode === "Voxel") {
                voxelObject.selectVoxel("static", hitVoxel);
            } else if (this.selectMode === "Face") {
                voxelObject.selectFace(
                    hitVoxel,
                    hitDirection,
                    "static"
                );
            } else if (this.selectMode === "Connected") {
                voxelObject.selectConnected(hitVoxel, "static");
            } else if (this.selectMode === "Color") {
                voxelObject.selectByColor(hitVoxel, "static");
            }
        }

        this.renderScene!();
        return;
    }

    if (isBrush) {
        voxelObject.resetSelectedArea("dynamic");

        if (isAreaSelection) {
            this.resetSelectSession();

            if (this.selectMode === "Cube") {
                this.selectSession.startCoords = hitVoxel.copy();

                voxelObject.selectVoxel("dynamic", hitVoxel);
            } else {
                this.selectSession.startCoords = new Vector3(
                    pointerPos.x,
                    pointerPos.y,
                    0
                );

                voxelObject.selectVoxelsByArray(
                    "dynamic",
                    getVoxelsOnRay(
                        pointerPos,
                        voxelObject,
                        canvasSize,
                        mvp,
                        true
                    )
                );
            }

            this.renderScene!();
            return;
        }

        // Build selection specifically for this click.
        if (this.editMode === "Add") {
            if (this.selectMode === "Voxel") {
                voxelObject.selectVoxel("dynamic", hitVoxel);
            } else if (this.selectMode === "Face") {
                voxelObject.selectFace(
                    hitVoxel,
                    hitDirection,
                    "dynamic",
                    true
                );
            }
        } else {
            // Paint and Remove operate only on existing voxels.
            if (!voxelObject.isVoxelNonEmpty(hitVoxel)) return;

            if (this.selectMode === "Voxel") {
                voxelObject.selectVoxel("dynamic", hitVoxel);
            } else if (this.selectMode === "Face") {
                voxelObject.selectFace(
                    hitVoxel,
                    hitDirection,
                    "dynamic"
                );
            } else if (this.selectMode === "Connected") {
                voxelObject.selectConnected(hitVoxel, "dynamic");
            } else if (this.selectMode === "Color") {
                voxelObject.selectByColor(hitVoxel, "dynamic");
            }
        }

        // Apply brush immediately.
        const newVoxel = new Voxel(this.#currentColor);

        if (this.editMode === "Add") {
            const tmp = voxelObject.modifySelectedVoxelsByFunction(
                "dynamic",
                (_, voxel) => voxel === null ? newVoxel : voxel
            );
            console.log(`[CoreController] Added ${tmp} voxels, in posiition: ${rayCastResults.voxelCoords}`)
        } else if (this.editMode === "Paint") {
            voxelObject.modifySelectedVoxelsByFunction(
                "dynamic",
                (_, voxel) => voxel !== null ? newVoxel : voxel
            );
        } else if (this.editMode === "Remove") {
            voxelObject.modifySelectedVoxelsByFunction(
                "dynamic",
                () => null
            );
        }

        voxelObject.resetSelectedArea("dynamic");
        this.renderScene();
        return;
    }

    if (this.editMode === "PickColor") {
        const pickedColorAsVector = voxelObject.getVoxel(hitVoxel)?.color;

        if (!pickedColorAsVector) return;

        const pickedColor: ColorRGB = vector4ToRgb(pickedColorAsVector);

        this.#colorPalette.setCustomColor(
            this.#currentColorId,
            pickedColor
        );

        this.setCurrentColor(this.#currentColorId);
    }
}       

    async handleSceneViewCanvasPickingInteraction(pickingInteractionId: number, clickPos: Vector2, canvasSize: Vector2){
        const pickingInteraction = getPickingInteractionFromId(pickingInteractionId);
        if(!pickingInteraction) return;

        if(pickingInteraction === 'SceneObject'){
            const clickedSceneObjectSceneId = pickingInteractionIdToSceneId(pickingInteractionId)
            if(clickedSceneObjectSceneId!=undefined){
                this.setSceneActiveVo(clickedSceneObjectSceneId);
            }else{
                throw Error("clicked scene object has illegal scene id");
            }
        }
        else if(pickingInteraction==='CameraGizmoPosX'){
            this.centerCameraAtPositiveX();
        }else if(pickingInteraction==='CameraGizmoNegX'){
            this.centerCameraAtNegativeX();
        }else if(pickingInteraction==='CameraGizmoPosY'){
            this.centerCameraAtPositiveY();
        }else if(pickingInteraction==='CameraGizmoNegY'){
            this.centerCameraAtNegativeY();
        }else if(pickingInteraction==='CameraGizmoPosZ'){
            this.centerCameraAtPositiveZ();
        }else if(pickingInteraction==='CameraGizmoNegZ'){
            this.centerCameraAtNegativeZ();        
        }else if(pickingInteraction==='MoveGizmoX'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                console.log(`[coreController] starting object move session for axis X`)
                this.#objectMoveSession.start(clickPos, "X", vo, camera, canvasSize);
            }                  
        }else if(pickingInteraction==='MoveGizmoY'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectMoveSession.start(clickPos, "Y", vo, camera, canvasSize);
            }                       
        }else if(pickingInteraction==='MoveGizmoZ'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectMoveSession.start(clickPos, "Z", vo, camera, canvasSize);
            }                         
        }else if(pickingInteraction==='ResizeGizmoNegX' ||pickingInteraction==='ResizeGizmoPosX'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectScaleSession.start(clickPos, "X", vo, camera, canvasSize);
            }                         
        }else if(pickingInteraction==='ResizeGizmoNegY' ||pickingInteraction==='ResizeGizmoPosY'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectScaleSession.start(clickPos, "Y", vo, camera, canvasSize);
            }                  
        }else if(pickingInteraction==='ResizeGizmoNegZ' ||pickingInteraction==='ResizeGizmoPosZ'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectScaleSession.start(clickPos, "Z", vo, camera, canvasSize);
            }                  
        }else if(pickingInteraction==='RotateGizmoNegX' || pickingInteraction==='RotateGizmoPosX' ){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectRotateSession.start(clickPos, "X", vo, camera, canvasSize);
            }                  
        }else if(pickingInteraction==='RotateGizmoNegY' || pickingInteraction==='RotateGizmoPosY'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectRotateSession.start(clickPos, "Y", vo, camera, canvasSize);
            }                  
        }else if(pickingInteraction==='RotateGizmoNegZ' || pickingInteraction==='RotateGizmoPosZ'){
            const vo = this.scene?.getActiveVoxelObject();
            const camera = this.scene?.getActiveCamera();
            if(vo && camera){
                this.#objectRotateSession.start(clickPos, "Z", vo, camera, canvasSize);
            }                  
        }
    }

    async #onPointerDownSceneView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){
        const pickingInteractionId = await this.readIdTexture!(pointerPos);
        //const rayCastResults = getFirstVoxelOnRay(camera, pointerPos, voxelObject, canvasSize, Matrices4.transform(voxelObject.getTransform()), camera.getProjectionMatrix(canvasSize), camera.getCameraView(), lastEmpty , hitOnExit);        
        //const hitVoxel : Vector3 | null = rayCastResults? rayCastResults.voxelCoords: null;

        if(pickingInteractionId){
            this.handleSceneViewCanvasPickingInteraction(pickingInteractionId, pointerPos, canvasSize )
            return;
        }
    }

    async #onPointerDownRenderView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){

    }

    async handleCanvasPointerDown(pointerPos: Vector2, canvasSize: Vector2){
        const initialized = this.initialized;
        const scene = this.scene;
        const camera = scene?.getActiveCamera();
        if(!initialized || !scene || !camera) return;
        
        if(this.editorView==='object'){
            this.#onPointerDownObjectView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='scene'){
            this.#onPointerDownSceneView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='render'){
            this.#onPointerDownRenderView(pointerPos, canvasSize, scene, camera);
        }            
    }

    async #onPointerMoveObjectView(
        pointerPos: Vector2,
        canvasSize: Vector2,
        scene: Scene,
        camera: Camera
    ) {
        const voxelObject = scene.getActiveVoxelObject();
        if (!voxelObject) return;

        const isAreaSelection =
            this.selectMode === "Cube" ||
            this.selectMode === "Marquee";

        const hasAreaSession = this.hasSelectSessionStarted() && isAreaSelection;
        
        const lastEmpty = this.editMode === "Add";

        const mvp = camera
            .getProjectionMatrix(canvasSize)
            .multMatrix(Matrices4.transform(voxelObject.getTransform()))
            .multMatrix(camera.getCameraView());
            
        // Move session handling
        if (this.hasVoxelsMoveSessionStarted()) {
            this.updateVoxelsMoveSession(pointerPos, canvasSize);
            this.renderScene!();
            return;
        }
        // Marquee session handling
        else if (hasAreaSession && this.selectMode === "Marquee") {
            const rectStart = this.selectSession.startCoords!;
            const rectEnd = pointerPos;

            const rectSize = new Vector2(
                Math.abs(rectEnd.x - rectStart.x),
                Math.abs(rectEnd.y - rectStart.y)
            );

            const minimalRect = new Vector2(1, 1);
            const epsilon = 1;

            let selectedVoxels: Vector3[] = [];

            if (  rectSize.x < minimalRect.x && rectSize.y < minimalRect.y) {
                selectedVoxels = getVoxelsOnRay(
                    Vectors.vector3To2(rectStart),
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else if (rectSize.x < minimalRect.x) {
                const rectEndWithEpsilon = new Vector2(
                    rectEnd.x + epsilon,
                    rectEnd.y
                );

                selectedVoxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    rectEndWithEpsilon,
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else if (rectSize.y < minimalRect.y) {
                const rectEndWithEpsilon = new Vector2(
                    rectEnd.x,
                    rectEnd.y + epsilon
                );

                selectedVoxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    rectEndWithEpsilon,
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else {
                selectedVoxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    rectEnd,
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            }

            voxelObject.resetSelectedArea("dynamic");

            const changed = voxelObject.selectVoxelsByArray(
                "dynamic",
                selectedVoxels
            );

            if (changed > 0) {
                this.renderScene!();
            }

            return;
        }
        // Cube session handling
        else if (hasAreaSession && this.selectMode === "Cube") {
            const rayCastResults = getFirstVoxelOnRay(
            camera,
            pointerPos,
            voxelObject,
            canvasSize,
            Matrices4.transform(voxelObject.getTransform()),
            camera.getProjectionMatrix(canvasSize),
            camera.getCameraView(),
            lastEmpty,
            true
            );

            if (!rayCastResults) return;
            const hitVoxel = rayCastResults.voxelCoords;

            if (!voxelObject.voxelExists(hitVoxel)) return;

            const allowEmpty = this.editMode !== "Move";

            const changed = voxelObject.selectCube(
                this.selectSession.startCoords!,
                hitVoxel,
                "dynamic",
                allowEmpty
            );

            if (changed) {
                this.renderScene!();
            }

            return;
        }
        //no session - only updating dynamic select
        else {
            voxelObject.resetSelectedArea("dynamic");

            const rayCastResults = getFirstVoxelOnRay(camera, pointerPos, voxelObject, 
                canvasSize, Matrices4.transform(voxelObject.getTransform()), 
                camera.getProjectionMatrix(canvasSize), camera.getCameraView(), lastEmpty , true);   
            const hitVoxel = rayCastResults?.voxelCoords;
            const hitDirection = rayCastResults?.hitDirection;
            let changed: boolean = false;

            if(hitVoxel && hitDirection){
                if (this.selectMode === "Voxel" || this.selectMode === "Cube") {
                    changed = voxelObject.selectVoxel("dynamic", hitVoxel);
                } else if (this.selectMode === "Face") {
                    changed = voxelObject.selectFace(
                        hitVoxel,
                        hitDirection,
                        "dynamic",
                        lastEmpty 
                    );
                    this.renderScene()
                } else if (this.selectMode === "Connected") {
                    changed = voxelObject.selectConnected(
                        hitVoxel,
                        "dynamic"
                    );
                } else if (this.selectMode === "Color") {
                    changed = voxelObject.selectByColor(
                        hitVoxel,
                        "dynamic"
                    );
                }
            }

            if(changed){
                this.renderScene();
            }
            return;
        }        
    }

    async #onPointerMoveSceneView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){
        if(!this.initialized){
            return;
        }

        if(this.#objectMoveSession.hasStarted()){
            const activeVo = scene.getActiveVoxelObject();
            if(!activeVo) return;            
            console.log(`[coreController] updating object move session`)
            this.#objectMoveSession.update(pointerPos, activeVo, camera, canvasSize);
            this.renderScene();
        }else if(this.#objectScaleSession.hasStarted()){
            const activeVo = scene.getActiveVoxelObject();
            if(!activeVo) return;                        
            this.#objectScaleSession.update(pointerPos, activeVo, camera, canvasSize)
            this.renderScene();
        }else if(this.#objectRotateSession.hasStarted()){
            const activeVo = scene.getActiveVoxelObject();
            if(!activeVo) return;  
            this.#objectRotateSession.update(pointerPos, activeVo, camera, canvasSize)
            this.renderScene();
        }
    }

    async #onPointerMoveRenderView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){

    }

    async handleCanvasPointerMove(pointerPos: Vector2, canvasSize: Vector2){
        const initialized = this.initialized
        const scene = this.scene;
        const camera = this.scene?.getActiveCamera(); 
        if(!initialized || !scene || !camera) return;
        
        if(this.editorView==='object'){
            this.#onPointerMoveObjectView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='scene'){
            this.#onPointerMoveSceneView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='render'){
            this.#onPointerMoveRenderView(pointerPos, canvasSize, scene, camera)
        }   
    }

    async #onPointerUpObjectView(
        pointerPos: Vector2,
        canvasSize: Vector2,
        scene: Scene,
        camera: Camera
    ) {
        const voxelObject = scene.getActiveVoxelObject();
        if (!voxelObject) return;

        if (this.hasVoxelsMoveSessionStarted()) {
            this.endVoxelsMoveSession();
        }

        if (this.hasCameraMoveSessionStarted()) {
            this.resetSelectSession();
            voxelObject.resetSelectedArea("dynamic");
            return;
        }

        const hasAreaSession =
            this.hasSelectSessionStarted() &&
            (this.selectMode === "Cube" || this.selectMode === "Marquee");

        if (!hasAreaSession) {
            voxelObject.resetSelectedArea("dynamic");
            this.resetSelectSession();
            this.handleCanvasPointerMove(pointerPos, canvasSize);
            this.renderScene!();
            return;
        }

        const isBrush =
            this.editMode === "Add" ||
            this.editMode === "Paint" ||
            this.editMode === "Remove";

        const isSelect =
            this.editMode === "Select" ||
            this.editMode === "Move";

        const lastEmpty = this.editMode === "Add";


        // Cube select session finalizing
        if (this.selectMode === "Cube") {
            const rayCastResults = getFirstVoxelOnRay(
                camera,
                pointerPos,
                voxelObject,
                canvasSize,
                Matrices4.transform(voxelObject.getTransform()),
                camera.getProjectionMatrix(canvasSize),
                camera.getCameraView(),
                lastEmpty,
                true
            );

            if (rayCastResults) {
                const hitVoxel = rayCastResults.voxelCoords;

                if (voxelObject.voxelExists(hitVoxel)) {
                    this.selectSession.endCoords = hitVoxel.copy();

                    voxelObject.selectCube(
                        this.selectSession.startCoords!,
                        hitVoxel,
                        "dynamic",
                        this.editMode !== "Move"
                    );
                }
            }
        }
        // Maqruee select session finalizing
        else if (this.selectMode === "Marquee") {
            const rectStart = this.selectSession.startCoords!;
            const rectEnd = pointerPos;

            const rectSize = new Vector2(
                Math.abs(rectEnd.x - rectStart.x),
                Math.abs(rectEnd.y - rectStart.y)
            );

            const mvp = camera
                .getProjectionMatrix(canvasSize)
                .multMatrix(Matrices4.transform(voxelObject.getTransform()))
                .multMatrix(camera.getCameraView());

            const minimalRect = new Vector2(1, 1);
            const epsilon = 1;

            let voxels: Vector3[];

            if (rectSize.x < minimalRect.x && rectSize.y < minimalRect.y) {
                voxels = getVoxelsOnRay(
                    Vectors.vector3To2(rectStart),
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else if (rectSize.x < minimalRect.x) {
                voxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    new Vector2(rectEnd.x + epsilon, rectEnd.y),
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else if (rectSize.y < minimalRect.y) {
                voxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    new Vector2(rectEnd.x, rectEnd.y + epsilon),
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            } else {
                voxels = marqueeSelectRectangle(
                    Vectors.vector3To2(rectStart),
                    rectEnd,
                    voxelObject,
                    canvasSize,
                    mvp,
                    true
                );
            }

            voxelObject.resetSelectedArea("dynamic");
            voxelObject.selectVoxelsByArray("dynamic", voxels);
        }

        // No session, performing other edits
        else if (isSelect) {
            voxelObject.copySelectedArea("dynamic", "static");
        } else if (isBrush) {
            const newVoxel = new Voxel(this.#currentColor);

            if (this.editMode === "Add") {
                voxelObject.modifySelectedVoxelsByFunction(
                    "dynamic",
                    (_, voxel) => voxel === null ? newVoxel : voxel
                );
            } else if (this.editMode === "Paint") {
                voxelObject.modifySelectedVoxelsByFunction(
                    "dynamic",
                    (_, voxel) => voxel !== null ? newVoxel : voxel
                );
            } else if (this.editMode === "Remove") {
                voxelObject.modifySelectedVoxelsByFunction(
                    "dynamic",
                    () => null
                );
            }
        }


        // Cleanup
        voxelObject.resetSelectedArea("dynamic");
        this.resetSelectSession();
        this.handleCanvasPointerMove(pointerPos, canvasSize);
        this.renderScene();
    }

    async #onPointerUpSceneView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){
        if(!this.initialized){
            return;
        }

        if(this.#objectMoveSession.hasStarted()){     
            console.log(`[coreController] ending object move session`)                   
            this.#objectMoveSession.end();
        }else if(this.#objectScaleSession.hasStarted()){                                    
            this.#objectScaleSession.end()
        }else if(this.#objectRotateSession.hasStarted()){            
            this.#objectRotateSession.end()
        }        
    }

    async #onPointerUpRenderView(pointerPos: Vector2, canvasSize: Vector2, scene: Scene, camera: Camera){

    }

    async handleCanvasPointerUp(pointerPos: Vector2, canvasSize: Vector2){
        const initialized = this.initialized
        const scene = this.scene;
        const camera = this.scene?.getActiveCamera(); 
        if(!initialized || !scene || !camera) return;
        
        if(this.editorView==='object'){
            this.#onPointerUpObjectView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='scene'){
            this.#onPointerUpSceneView(pointerPos, canvasSize, scene, camera);
        }else if(this.editorView==='render'){
            this.#onPointerUpRenderView(pointerPos, canvasSize, scene, camera)
        }        
    }

    //scene

    isSceneVoGridOn(): boolean|undefined{
        if(!this.initialized || !this.scene) return undefined;
        else return this.scene!.getSceneOptionsVoGrid();        
    }

    isSceneActiveVoBorderOutlineOn(): boolean|undefined{
        if(!this.initialized || !this.scene) return undefined;
        else return this.scene!.getSceneOptionsActiveVoBorderOutline();
    }

    isSceneAxisBorderXOn(): boolean|undefined{
        if(!this.initialized || !this.scene) return undefined;
        else return this.scene!.getSceneOptionsAxisBorderX();
    }

    isSceneAxisBorderYOn(): boolean|undefined{
        if(!this.initialized || !this.scene) return undefined;
        else return this.scene!.getSceneOptionsAxisBorderY();
    }
    
    isSceneAxisBorderZOn(): boolean|undefined{
        if(!this.initialized || !this.scene) return undefined;
        else return this.scene!.getSceneOptionsAxisBorderZ();
    }    

    toggleSceneVoGridOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene!.toggleSceneOptionVoGrid();        
        this.renderScene();
        return true;
    }

    toggleSceneActiveVoBorderOutlineOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene!.toggleSceneOptionsActiveVoBorderOutline();
        this.renderScene();
        return true;
    }

    toggleAxisBorderXOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene!.toggleSceneOptionsAxisBorderX();
        this.renderScene();
        return true;
    }

    toggleAxisBorderYOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene!.toggleSceneOptionsAxisBorderY();
        this.renderScene();
        return true;
    }
    
    toggleAxisBorderZOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene!.toggleSceneOptionsAxisBorderZ();
        this.renderScene();
        return true;
    }    

    toggleActiveVoGrid(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleSelectedObjectWireframe();
        this.renderScene();
        return true;
    }

    toggleActiveVoBorderGrid(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleSelectedObjectBorderGrid();
        this.renderScene();
        return true;
    }

    toggleActiveVoBorderOutline(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleSelectedObjectBorderOutline();
        this.renderScene();
        return true
    }

    isActiveVoGridOn():boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getobjectViewEditorOptions();
        return options.voxelObjectGrid;
    }

    isActiveVoBorderGridOn():boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getobjectViewEditorOptions();
        return options.borderGrid;
    }

    isActiveVoBorderOutlineOn():boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getobjectViewEditorOptions();
        return options.borderOutline;
    }

    toggleCameraControllGizmo(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleCameraControllGizmo();
        this.renderScene();
        return true;
    }

    toggleObjectMoveGizmo(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleObjectMoveGizmo();
        this.renderScene();
        return true;
    }

    setObjectMoveGizmo(on: boolean){
        if(!this.initialized || !this.scene) return false;
        this.scene.setObjectMoveGizmo(on);
        this.renderScene();
        return true;
    }

    toggleObjectResizeGizmo(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleObjectResizeGizmo();
        this.renderScene();
        return true;
    }

    toggleObjectRotateGizmo(){
        if(!this.initialized || !this.scene) return false;
        this.scene.toggleObjectRotateGizmo();
        this.renderScene();
        return true;
    }

    isCameraControllGizmoOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getSceneGizmosRenderOptions();
        return options.cameraControllGizmo;
    }

    isObjectMoveGizmoOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getSceneGizmosRenderOptions();
        return options.objectMoveGizmo;
    }

    isObjectResizeGizmoOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getSceneGizmosRenderOptions();
        return options.objectResizeGizmo;
    }

    isObjectRotateGizmoOn(): boolean{
        if(!this.initialized || !this.scene) return false;
        const options = this.scene.getSceneGizmosRenderOptions();
        return options.objectRotateGizmo;
    }    

    setSceneActiveObject(sceneId: number){
        if(!this.initialized || !this.scene) return;
        const obj: SceneObject | undefined = this.scene.getObjectById(sceneId);
        if(obj){
            if(obj instanceof VoxelObject){
                this.scene.setActiveVoxelObjectId(sceneId);
            }else if(obj instanceof Camera){
                this.scene.setActiveCameraId(sceneId);
            }
            this.renderScene();
        }        
    }

    setSceneActiveCamera(sceneId: number){
        if(!this.initialized || !this.scene) return;
        if(this.scene.setActiveCameraId(sceneId)){
            this.renderScene()
        }
    }

    setSceneActiveVo(sceneId: number){
        if(!this.initialized || !this.scene) return;
        if(this.scene.setActiveVoxelObjectId(sceneId)){
            
            this.renderScene()
        }
    }

    deleteSceneObject(sceneId: number){
        if(!this.initialized || !this.scene) return;
        if(this.scene.removeObject(sceneId)){
            this.renderScene()
        }                
    }

    toggleSceneObjectEnabled(sceneId: number){
        if(!this.initialized || !this.scene) return;
        if(this.scene.toggleObjectEnabled(sceneId)){
            this.renderScene()
        }              
    }

    //returns null if editor is uninitialized or if scene is null
    getSceneObjectsOfType<T extends SceneObject>(objType: abstract new (...args: any[]) => T): T[] | null{
        if(!this.initialized || !this.scene) {            
            return null;
        }
        return this.scene.getObjectsOfType(objType);
    }

    addNewVoxelObject(name: string = "VoxelObject", factoryFunction: ((name: string)=>VoxelObject) = getBasicSampleVoxelObject){
        if(!this.initialized || !this.scene) return;
        const vo = factoryFunction(name);
        if(this.scene.addObject(vo)){
            this.renderScene()
        }
        
    }

    addNewCamera(name: string = "Camera", factoryFunction: ((name: string)=>Camera) = getSampleCamera){
        if(!this.initialized || !this.scene) return;
        const c = factoryFunction(name);
        if(this.scene.addObject(c)){
        this.renderScene();
        }
    }

    //returns false if not initialized
    isCameraActiveById(sceneId: number): boolean{
        if(!this.initialized || !this.scene) return false;
        return this.scene.isCameraActiveById(sceneId);        
    }

    //returns false if not initialized
    isVoActiveById(sceneId: number): boolean{
        if(!this.initialized || !this.scene) return false;
        return this.scene.isVoxelObjectSelectedById(sceneId);        
    }    

    // if at any point change of scene will be possible this should be modified
    // so that it automatically subscribes to a new scene
    subscribeObjectEnabledChangeSceneEvent(listener: ()=>void): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene.objectEnabledChangeEvent.subscribe(listener);
        return true;
    }

    subscribeObjectListChangedSceneEvent(listener: ()=>void): boolean{
        if(!this.initialized || !this.scene) return false;
        this.scene.objectListChangedEvent.subscribe(listener);
        return true;        
    }

    subscribeObjectAddedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.objectAddedEvent.subscribe(listener);
        return true;
    }

    subscribeObjectRemovedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.objectRemovedEvent.subscribe(listener);
        return true;
    }

    subscribeActiveVoChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeVoChanged.subscribe(listener);
        return true;
    }

    subscribeActiveCameraChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeCameraChanged.subscribe(listener);
        return true;
    }

    subscribeActiveVoSelectedAreaChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeVoSelectedAreaChangeEvent.subscribe(listener);        
        return true;
    }

    subscribeActiveVoVoxelsChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeVoVoxelsChangeEvent.subscribe(listener);        
        return true;
    }

    subscribeActiveVoTransformChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeVoTransformChangeEvent.subscribe(listener);        
        return true;
    }

    subscribeActiveVoSizeChangedSceneEvent(listener: ()=>void){
        if(!this.initialized || !this.scene) return false;
        this.scene.activeVoSizeChangeEvent.subscribe(listener);        
        return true;
    }

    //color

    //current color should in most cases have alpha of 255
    #colorPalette: ColorPalette = new ColorPalette();
    #currentColorId: number = 0;
    #currentColor: Vector4 = rgbToVector4(this.#colorPalette.getColor(this.#currentColorId)!,255);

    getColorPalette(): ColorPalette{
        return this.#colorPalette;
    }

    getCurrentColor(): Vector4{
        return this.#currentColor;
    }

    getCurrentColorRgb(): ColorRGB{
        return vector4ToRgb(this.#currentColor);
    }

    getCurrentColorId(): number{
        return this.#currentColorId;
    }

    setCurrentColor(id: number): boolean{
        if(id>=0 && id < this.#colorPalette.paletteSize){
            const newColorRgb = this.#colorPalette.getColor(id)!;
            this.#currentColor = rgbToVector4(newColorRgb);
            this.#currentColorId = id;            
            return true;
        }
        return false;        
    }    

    setCustomColor(colorId: number, newColor: ColorRGB): void{
        this.#colorPalette.setCustomColor(colorId, newColor);
    }

    //voxel object advanced modifiers

    getVoxelObjectSize(): (Vector3 | null){
        if(!this.initialized) return null;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return null;     
        return voxelObject.getGridSize();   
    }


    setVoxelObjectSizeX(x: number): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(x,oldSize.y,oldSize.z);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;
    }

    setVoxelObjectSizeY(y: number): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x,y,oldSize.z);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;
    }

    setVoxelObjectSizeZ(z: number): boolean{
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x,oldSize.y,z);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;
    }  

    addVoxelObjectSizeX(delta: number){
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x + delta,oldSize.y,oldSize.z);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;
    }

    addVoxelObjectSizeY(delta: number){
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x,oldSize.y+delta,oldSize.z);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;        
    }
    
    addVoxelObjectSizeZ(delta: number){
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x,oldSize.y,oldSize.z+delta);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;     
    }    

    setVoxelObjectSize(newSize: Vector3){
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;   
    }

    resizeVoxelObjectByScalar(mult: number){
        if(!this.initialized) return false;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return false;     
        const oldSize = voxelObject.getGridSize().copy();
        const newSize = new Vector3(oldSize.x*mult,oldSize.y*mult,oldSize.z*mult);
        const resizeSuccess = voxelObject.resize(newSize);           
        if(resizeSuccess){
            this.renderScene!();
        }
        return resizeSuccess;    
    }

    getVoxelObjectMaxGridSize(): Vector3{
        return VoxelObject.maxGridSize;
    }

    fillVoxelObjectSelectedArea(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        const newVoxel = new Voxel(this.#currentColor);
        const objectModified: boolean = voxelObject.modifySelectedVoxelsByFunction("static" ,(_,v)=>v!==null? v : newVoxel) > 0;
        if(objectModified){
            this.renderScene!();
        }        
    }

    emptyVoxelObjectSelectedArea(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;
        
        const objectModified: boolean = voxelObject.modifySelectedVoxelsByFunction("static", ()=>null) > 0;
        if(objectModified){
            this.renderScene!();
        }        
    }    

    reverseVoxelObjectSelectedArea(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        const newVoxel = new Voxel(this.#currentColor);
        const objectModified: boolean = voxelObject.modifySelectedVoxelsByFunction("static", (_, v)=>{
            return v===null? newVoxel : null}
        ) > 0;

        if(objectModified){
            this.renderScene!();
        }        
    }        

    fillVoxelObjectVoxels(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        const objectModified: boolean = voxelObject.selectVoxelsByFunction("dynamic", (v)=>v===null) > 0;
        const newVoxel = new Voxel(this.#currentColor);
        voxelObject.modifySelectedVoxelsByFunction("dynamic", (_,v)=>{
            return v===null? newVoxel : v
        });
        voxelObject.resetSelectedArea("dynamic");
        if(objectModified){
            this.renderScene!();
        }
    }

    emptyVoxelObjectVoxels(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        const objectModified: boolean = voxelObject.selectVoxelsByFunction("dynamic", (v)=>v!==null) > 0;
        voxelObject.modifySelectedVoxelsByFunction("dynamic",()=>null);
        voxelObject.resetSelectedArea("dynamic");
        if(objectModified){
            this.renderScene!();
        }
    }

    reverseVoxelObjectVoxels(){
        if(!this.initialized) return;
        const scene = this.scene!;
        const voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        const newVoxel = new Voxel(this.#currentColor);
        voxelObject.modifySelectedVoxelsByFunction("dynamic", (_,v)=>v===null?newVoxel:null);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    regenerateVoxelObjectToCube(){
        if(!this.initialized) return;
        this.fillVoxelObjectVoxels()
    }

    regenerateVoxelObjectToSphere(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.loadGrid(generateSphereVoxelArray(voxelObject.getGridSize(), this.#currentColor))
        this.renderScene!();
    }

    regenerateVoxelObjectToPyramid(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.loadGrid(generatePyramidVoxelArray(voxelObject.getGridSize(), this.#currentColor))
        this.renderScene!();
    }

    regenerateVoxelObjectToCylinder(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.loadGrid(generateCylinderVoxelArray(voxelObject.getGridSize(), this.#currentColor));
        this.renderScene!();
    }

    flipObjectSelectedAreaByX(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.flipSelectedVoxels("static", true, false, false);
        this.renderScene!();        
    }

    flipObjectSelectedAreaByY(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.flipSelectedVoxels("static", false, true, false);
        this.renderScene!();        
    }
    
    flipObjectSelectedAreaByZ(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.flipSelectedVoxels("static", false, false, true);
        this.renderScene!();        
    }    

    rotateObjectSelectedAreaByX(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.rotateSelectedVoxels("static", true, false , false);
        this.renderScene!();        
    }

    rotateObjectSelectedAreaByY(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.rotateSelectedVoxels("static", false, true , false);
        this.renderScene!();        
    }
    
    rotateObjectSelectedAreaByZ(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.rotateSelectedVoxels("static", false, false , true);
        this.renderScene!();        
    }    

    flipVoxelObjectByX(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        voxelObject.flipSelectedVoxels("dynamic",true,false,false);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    flipVoxelObjectByY(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;
        
        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        voxelObject.flipSelectedVoxels("dynamic",false,true,false);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    flipVoxelObjectByZ(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        voxelObject.flipSelectedVoxels("dynamic",false,false,true);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    rotateVoxelObjectByX(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        voxelObject.rotateSelectedVoxels("dynamic",true,false,false);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    rotateVoxelObjectByY(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic", ()=>true);
        voxelObject.rotateSelectedVoxels("dynamic",false,true,false);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }

    rotateVoxelObjectByZ(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        voxelObject.selectVoxelsByFunction("dynamic" , ()=>true);
        voxelObject.rotateSelectedVoxels("dynamic",false,false,true);
        voxelObject.resetSelectedArea("dynamic");
        this.renderScene!();
    }


    getVoxelObjectSelectedVoxelsCount(){
        if(!this.initialized) return;
        const scene = this.scene!;
        let voxelObject = scene.getActiveVoxelObject();
        if(!voxelObject) return;

        return voxelObject.getSelectedVoxelsCount("static");
    }

    // Select and edit modes

    notifyOfEditModeChange(){
        this.editModeChangedEvent.emit();
    }
    editModeChangedEvent: AppCoreEvent<void> = new AppCoreEvent();

    
    getEditMode(): EditMode{
        return this.editMode;
    }

    setEditMode(editMode: EditMode){
        // Reset static select area
        // without it for example user could select empty area and then choose move mode to perform illegal action
        if(!this.initialized) return;

        const oldEditMode: EditMode = this.editMode;
        if(selectToEditCompatibility.get(this.selectMode)?.has(editMode)){            
            if(this.scene && this.scene.getActiveVoxelObject()){
                const vo = this.scene.getActiveVoxelObject()!;
                vo.resetSelectedArea('dynamic');
                vo.resetSelectedArea('static')
                this.renderScene()
                
            }             
            this.editMode = editMode;
            if(this.editMode === 'Move'){
                this.setObjectMoveGizmo(true);
            }else{
                this.setObjectMoveGizmo(false);
            }
            if(editMode!==oldEditMode) this.notifyOfEditModeChange();
        }
    }

    notifyOfSelectModeChange(){
        this.selectModeChangedEvent.emit();
    }
    selectModeChangedEvent: AppCoreEvent<void> = new AppCoreEvent();

    getSelectMode(): SelectMode{
        return this.selectMode;
    }

    //expects that each select mode has at least one compatible edit mode
    setSelectMode(selectMode: SelectMode){
        if(!this.initialized) return;

        
        const oldSelectMode: SelectMode = this.selectMode;
        if(!editToSelectCompatibility.get(this.editMode)?.has(selectMode)){
            this.setEditMode(selectToEditCompatibility.get(selectMode)!.values().next().value!);            
        }
        this.selectMode = selectMode
        if(this.scene && this.scene.getActiveVoxelObject()){
            const vo = this.scene.getActiveVoxelObject()!;
            vo.resetSelectedArea('dynamic');
            vo.resetSelectedArea('static')
            this.renderScene();
        }        
        if(oldSelectMode!==selectMode){
            this.notifyOfSelectModeChange();
        }
    }    


    //editor view
    setEditorView(editorView: EditorView){
        const editorViewChanged = this.editorView !== editorView;
        this.editorView = editorView;
        
        if(this.editorView=='render' || this.editorView=='scene'){
            if(this.scene && this.scene.getActiveCamera() && this.scene.getActiveVoxelObject()){
                const camera = this.scene.getActiveCamera()!;
                camera.target = new Vector3(0,0,0)
            }
        }else if(this.editorView=='object'){
            if(this.scene && this.scene.getActiveCamera() && this.scene.getActiveVoxelObject()){
                const camera = this.scene.getActiveCamera()!;
                const obj = this.scene.getActiveVoxelObject()!;
                camera.target = obj.getTransformTranslation();
            }            
        }
        if(editorViewChanged){
            this.renderScene();
        }
    }

    getEditorView(): EditorView{
        return this.editorView;
    }
}

interface SceneObjectTransformSession{
    start(...args: any[]): void;
    update(...args: any[]): void;
    end(...args: any[]): void;
    hasStarted(): boolean;
}

class ObjectTransformMoveSession implements SceneObjectTransformSession{
    #hasStarted: boolean = false;    
    #pivot: Vector3 | undefined;
    #plane: Plane | undefined;
    #axis: Axis | undefined
    #sessionBegPlanePoint: Vector3|undefined;
    #initialTranslation: Vector3|undefined;

    start(
        sessionBegSs: Vector2,
        axis: Axis,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {        

        const pivot = Spaces.modelToWorld(new Vector3(0,0,0), Matrices4.transform(voxelObject.getTransform()));
        const sessionBegNear = Spaces.screenToWorld(sessionBegSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionBegFar = Spaces.screenToWorld(sessionBegSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionBegVector = sessionBegFar.subVector(sessionBegNear);
        const sessionBegDir = sessionBegVector.normalize();

        const axisNormal = getNormalOfPlaneWithAxis(axis, sessionBegDir).normalize();
        const plane = new Plane(axisNormal, pivot);
        this.#plane = plane;        

        const sessionBegRay = new Ray(sessionBegNear, sessionBegDir);        
        const sessionBegPlanePoint = IntersectionTests.planeRayIntersection(sessionBegRay, plane);

        if(sessionBegPlanePoint!==undefined){            
            this.#hasStarted = true;
            this.#axis = axis;
            this.#pivot = pivot;
            this.#plane = plane;
            this.#sessionBegPlanePoint = sessionBegPlanePoint;
            this.#initialTranslation = voxelObject.getTransformTranslation().copy();
        }else{
            this.end();
            return;
        }
    }

    update(
        sessionUpdateSs: Vector2,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {
        if(!this.#hasStarted
        || !this.#axis
        || !this.#pivot
        || !this.#plane
        || !this.#sessionBegPlanePoint
        || !this.#initialTranslation){
            this.end();
            return;
        }
        
        const axis = this.#axis;
        const plane = this.#plane;        
        const sessionBegPlanePoint = this.#sessionBegPlanePoint;        
        
        const sessionUpdateNear = Spaces.screenToWorld(sessionUpdateSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionUpdateFar = Spaces.screenToWorld(sessionUpdateSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionUpdateVector = sessionUpdateFar.subVector(sessionUpdateNear);
        const sessionUpdateDir = sessionUpdateVector.normalize();
        const sessionUpdateRay = new Ray(sessionUpdateNear, sessionUpdateDir);
        const sessionUpdatePlanePoint = IntersectionTests.planeRayIntersection(sessionUpdateRay, plane);  
        
        if(sessionUpdatePlanePoint===undefined){
            this.end();
            return;
        }

        const begToUpdateVector = sessionUpdatePlanePoint.subVector(sessionBegPlanePoint);
        const deltaTranslation = new Vector3(0,0,0);
        if(axis==="X"){
            deltaTranslation.x = begToUpdateVector.x;
        }else if(axis==="Y"){
            deltaTranslation.y = begToUpdateVector.y;
        }else if(axis==="Z"){
            deltaTranslation.z = begToUpdateVector.z;
        }
        const newTranslationVector = this.#initialTranslation.addVector(deltaTranslation)

        voxelObject.setTransformTranslation(newTranslationVector);
    }

    end(): void {
        this.#hasStarted = false;
        this.#axis = undefined;
        this.#pivot = undefined;
        this.#plane = undefined;
        this.#sessionBegPlanePoint = undefined;
        this.#initialTranslation = undefined;
    }

    hasStarted(): boolean {
        return this.#hasStarted;
    }
}

class ObjectTransformResizeSession implements SceneObjectTransformSession {    
    #hasStarted: boolean = false;    
    #pivot: Vector3 | undefined;
    #plane: Plane | undefined;
    #axis: Axis | undefined
    #sessionBegPlanePoint: Vector3|undefined;
    #initialScale: Vector3|undefined;

    start(
        sessionBegSs: Vector2,
        axis: Axis,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {        
        const pivot = new Vector3(0,0,0);

        const sessionBegNear = Spaces.screenToModel(sessionBegSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView(), Matrices4.transform(voxelObject.getTransform()));
        const sessionBegFar = Spaces.screenToModel(sessionBegSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView(), Matrices4.transform(voxelObject.getTransform()));
        const sessionBegVector = sessionBegFar.subVector(sessionBegNear);
        const sessionBegDir = sessionBegVector.normalize();
        const sessionBegRay = new Ray(sessionBegNear, sessionBegDir);
        
        const axisNormal = getNormalOfPlaneWithAxis(axis, sessionBegDir).normalize();
        const plane = new Plane(axisNormal, pivot);
        this.#plane = plane;

        const sessionBegPlanePoint = IntersectionTests.planeRayIntersection(sessionBegRay, plane);

        if(sessionBegPlanePoint!==undefined){            
            this.#hasStarted = true;
            this.#axis = axis;
            this.#pivot = pivot;
            this.#plane = plane;
            this.#sessionBegPlanePoint = sessionBegPlanePoint;
            this.#initialScale = voxelObject.getTransformScale().copy();
        }else{
            this.end();
            return;
        }
    }

    update(
        sessionUpdateSs: Vector2,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {
        if(!this.#hasStarted
        || !this.#axis
        || !this.#pivot
        || !this.#plane
        || !this.#sessionBegPlanePoint
        || !this.#initialScale){
            this.end();
            return;
        }

        const pivot = this.#pivot;
        const axis = this.#axis;
        const plane = this.#plane;        
        const sessionBegPlanePoint = this.#sessionBegPlanePoint;
        
        const sessionUpdateNear = Spaces.screenToModel(sessionUpdateSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView(), Matrices4.transform(voxelObject.getTransform()));
        const sessionUpdateFar = Spaces.screenToModel(sessionUpdateSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView(), Matrices4.transform(voxelObject.getTransform()));
        const sessionUpdateVector = sessionUpdateFar.subVector(sessionUpdateNear);
        const sessionUpdateDir = sessionUpdateVector.normalize();
        const sessionUpdateRay = new Ray(sessionUpdateNear, sessionUpdateDir);
        const sessionUpdatePlanePoint = IntersectionTests.planeRayIntersection(sessionUpdateRay, plane);  
        
        if(sessionUpdatePlanePoint===undefined){
            this.end();
            return;
        }

        const pivotToBegPlanePoint = sessionBegPlanePoint.subVector(pivot);
        const pivotToUpdatePlanePoint = sessionUpdatePlanePoint.subVector(pivot);

        const pivotToBegPlanePointDist = pivotToBegPlanePoint.length();
        const pivotToUpdatePlanePointDist = pivotToUpdatePlanePoint.length(); 

        if (fequal(pivotToBegPlanePointDist,0)) {
            return;
        }

        const scaleFactor = pivotToUpdatePlanePointDist/pivotToBegPlanePointDist;
        const newScale = this.#initialScale.copy();

        if(axis==="X"){
            newScale.x*=scaleFactor;
        }else if(axis==="Y"){
            newScale.y*=scaleFactor;
        }else if(axis==="Z"){
            newScale.z*=scaleFactor;
        }
        voxelObject.setTransformScale(newScale);
    }

    end(): void {
        this.#hasStarted = false;
        this.#axis = undefined;
        this.#pivot = undefined;
        this.#plane = undefined;
        this.#sessionBegPlanePoint = undefined;
        this.#initialScale = undefined;
    }

    hasStarted(): boolean {
        return this.#hasStarted;
    }
}

class ObjectTransformRotateSession implements SceneObjectTransformSession {
    
    #hasStarted: boolean = false;    
    #pivot: Vector3 | undefined;
    #plane: Plane | undefined;
    #axis: Axis | undefined
    #sessionBegPlanePoint: Vector3|undefined;
    #initialRotation: Vector3|undefined;

    start(
        sessionBegSs: Vector2,
        axis: Axis,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {        
        const pivot = Spaces.modelToWorld(new Vector3(0,0,0), Matrices4.transform(voxelObject.getTransform()));
        const axisNormal = getNormalFromAxis(axis).normalize();
        const plane = new Plane(axisNormal, pivot);
        this.#plane = plane;

        const sessionBegNear = Spaces.screenToWorld(sessionBegSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionBegFar = Spaces.screenToWorld(sessionBegSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionBegVector = sessionBegFar.subVector(sessionBegNear);
        const sessionBegDir = sessionBegVector.normalize();
        const sessionBegRay = new Ray(sessionBegNear, sessionBegDir);
        const sessionBegPlanePoint = IntersectionTests.planeRayIntersection(sessionBegRay, plane);

        if(sessionBegPlanePoint!==undefined){            
            this.#hasStarted = true;
            this.#axis = axis;
            this.#pivot = pivot;
            this.#plane = plane;
            this.#sessionBegPlanePoint = sessionBegPlanePoint;
            this.#initialRotation = voxelObject.getTransformRotation().copy();
        }else{
            this.end();
            return;
        }
    }

    update(
        sessionUpdateSs: Vector2,
        voxelObject: VoxelObject,
        camera: Camera,
        canvasSize: Vector2
    ): void {
        if(!this.#hasStarted
        || !this.#axis
        || !this.#pivot
        || !this.#plane
        || !this.#sessionBegPlanePoint
        || !this.#initialRotation){
            this.end();
            return;
        }

        const pivot = this.#pivot;
        const axis = this.#axis;
        const plane = this.#plane;        
        const sessionBegPlanePoint = this.#sessionBegPlanePoint;
        const axisNormal = getNormalFromAxis(axis).normalize();
        
        const sessionUpdateNear = Spaces.screenToWorld(sessionUpdateSs, canvasSize, 0, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionUpdateFar = Spaces.screenToWorld(sessionUpdateSs, canvasSize, 1, 1, camera.getProjectionMatrix(canvasSize), camera.getCameraView());
        const sessionUpdateVector = sessionUpdateFar.subVector(sessionUpdateNear);
        const sessionUpdateDir = sessionUpdateVector.normalize();
        const sessionUpdateRay = new Ray(sessionUpdateNear, sessionUpdateDir);
        const sessionUpdatePlanePoint = IntersectionTests.planeRayIntersection(sessionUpdateRay, plane);  
        
        if(sessionUpdatePlanePoint===undefined){
            this.end();
            return;
        }

        const pivotToBegPlanePoint = sessionBegPlanePoint.subVector(pivot);
        const pivotToUpdatePlanePoint = sessionUpdatePlanePoint.subVector(pivot);

        const pivotToBegPlanePointDir = pivotToBegPlanePoint.normalize();
        const pivotToUpdatePlanePointDir = pivotToUpdatePlanePoint.normalize();        

        const baseAngleToAdd = Math.acos( pivotToBegPlanePointDir.dotProduct(pivotToUpdatePlanePointDir)  );
        const rotationDirection = axisNormal.dotProduct( pivotToBegPlanePointDir.crossProduct(pivotToUpdatePlanePointDir) )
        const angleSign = rotationDirection >= 0 ? 1.0 : -1.0;
        const angleToAdd = baseAngleToAdd * angleSign;
        const initialMatrix = Matrices4.rotation(
            this.#initialRotation.x,
            this.#initialRotation.y,
            this.#initialRotation.z
        );

        const deltaMatrix = axis === "X"
            ? Matrices4.rotationX(angleToAdd)
            : axis === "Y"
                ? Matrices4.rotationY(angleToAdd)
                : Matrices4.rotationZ(angleToAdd);
        const newMatrix = deltaMatrix.multMatrix(initialMatrix);
        const newRotationMatrix = Matrices4.getRotationFromMatrix(newMatrix);

        voxelObject.setTransformRotation(newRotationMatrix);
    }

    end(): void {
        this.#hasStarted = false;
        this.#axis = undefined;
        this.#pivot = undefined;
        this.#plane = undefined;
        this.#sessionBegPlanePoint = undefined;
        this.#initialRotation = undefined;
    }

    hasStarted(): boolean {
        return this.#hasStarted;
    }
}
import type {Action} from "./index.mjs";
export function createInput(post:(op:number,...args:(string|number)[])=>unknown):{
 execute(action:Action,view:{width:number;height:number;w:number;h:number},valid:()=>boolean):Promise<unknown>;
 release():void;
};

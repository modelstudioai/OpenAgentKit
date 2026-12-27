export interface State {phase:string; reason?:string;text?:string;summary?:string}
export interface Action {op:string;key?:string;keys?:string[];x?:number;y?:number}
export class ComputerConversation{ constructor(limits:{fastFrames:number;slowFrames:number}); }
export class SkydiveAgent{
constructor(options:{host:{call:(action:Action)=>Promise<unknown>};infer:unknown;active:()=>boolean;conversation:ComputerConversation;publish:(value:State)=>void;onError:(error:unknown)=>void});
submit(text:string,options:{turnId:string}):Promise<unknown>|undefined;
steer(text:string,options:{turnId:string}):boolean;
cancel(reason?:string):Promise<unknown>;
close():Promise<void>;
}
export function createComputerModel(options:{transport:(payload:unknown,signal:AbortSignal)=>Promise<unknown>}):unknown;

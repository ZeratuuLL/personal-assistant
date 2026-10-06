export const ownedWindowSize={width:640,height:480} as const;
export const ownedWindowSizeTolerancePx=32;

export type OwnedWindowGeometry={left:number;top:number;width:number;height:number};
export type WindowGeometryLike=Partial<OwnedWindowGeometry>;

const integer=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=-32768&&Number(value)<=32768;

export function focusedWindowGeometry(value:WindowGeometryLike):OwnedWindowGeometry|null {
 return integer(value.left)&&integer(value.top)&&integer(value.width)&&integer(value.height)&&value.width>=ownedWindowSize.width&&value.height>=ownedWindowSize.height?{left:value.left,top:value.top,width:value.width,height:value.height}:null;
}

export function rightAdjacentGeometry(base:OwnedWindowGeometry):OwnedWindowGeometry {
 return {left:base.left+base.width,top:base.top,...ownedWindowSize};
}

export function boundedOwnedWindowSize(value:WindowGeometryLike):boolean {
 return integer(value.left)&&integer(value.top)&&integer(value.width)&&integer(value.height)&&Math.abs(value.width-ownedWindowSize.width)<=ownedWindowSizeTolerancePx&&Math.abs(value.height-ownedWindowSize.height)<=ownedWindowSizeTolerancePx;
}

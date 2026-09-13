import type {Page} from 'playwright-core';
import type {RoomOption} from './rooms.js';
export type PointsError='POINTS_CONTROL_UNAVAILABLE'|'POINTS_VIEW_UNVERIFIED'|'POINTS_DATA_UNVERIFIED';
export interface PointsStatus {pointsChecked:boolean;pointsError?:PointsError}
// Reward offers already arrive in the complete room payload. The Points view
// corroborates absence; selecting it does not fetch a second availability response.
export async function verifyPointsAvailability(page:Page,rooms:RoomOption[]):Promise<PointsStatus>{
  if(rooms.some(room=>room.points))return {pointsChecked:true};
  const button=page.getByRole('button',{name:'Points',exact:true}).filter({visible:true});
  try{
    try{await button.waitFor({state:'visible',timeout:5000});}catch{return {pointsChecked:false,pointsError:'POINTS_CONTROL_UNAVAILABLE'};}
    if(await button.count()!==1)return {pointsChecked:false,pointsError:'POINTS_CONTROL_UNAVAILABLE'};
    await button.click({timeout:5000});
    const pressed=page.getByRole('button',{name:'Points',exact:true,pressed:true}).filter({visible:true});
    await pressed.waitFor({state:'visible',timeout:5000});
    const unavailable=page.getByText('Pay with points is not available for the selected dates.',{exact:true}).filter({visible:true});
    try{await unavailable.waitFor({state:'visible',timeout:3000});}catch{return {pointsChecked:false,pointsError:'POINTS_DATA_UNVERIFIED'};}
    return await pressed.count()===1?{pointsChecked:true}:{pointsChecked:false,pointsError:'POINTS_VIEW_UNVERIFIED'};
  }catch{return {pointsChecked:false,pointsError:'POINTS_VIEW_UNVERIFIED'};}
}

import { Injectable,BadRequestException } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { LocalStorageProvider } from './local-providers';
@Injectable()
export class LocalVideoProcessor {
 constructor(private readonly files:LocalStorageProvider){}
 async compress(key:string){const out=key+'-720';try{
  await promisify(execFile)(process.env.CHAT_FFMPEG_PATH??'ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file,pipe','-max_alloc','268435456','-i',this.files.path(key),'-t','120','-vf',"scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2",'-c:v','libx264','-preset','fast','-crf','28','-c:a','aac','-movflags','+faststart','-f','mp4',this.files.path(out)],{timeout:60000,maxBuffer:1048576});
  const bytes=await readFile(this.files.path(out));if(bytes.length>26214400)throw new BadRequestException();return {object_key:out,size:bytes.length,mime:'video/mp4',sha256:createHash('sha256').update(bytes).digest('hex')};
 }catch{throw new BadRequestException('Local video compression unavailable or failed; install local ffmpeg. Video was not published.');}}
}

// Generating a per-pair certificate never installs it in a trust store.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {isIPv4} from 'node:net';
import {randomBytes,X509Certificate} from 'node:crypto';
const win=promisify(execFile);
export function isLanV4(s){
 if(!isIPv4(s))return false;
 const [a,b]=s.split('.').map(Number);
 return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);
}
export async function makeLanCertificate(ip){
 if(!isLanV4(ip)&&ip!=='127.0.0.1')throw Error('private_ipv4_required');
 const pwd=randomBytes(24).toString('base64url');
 // Script is constant: neither endpoint nor passphrase appears in process arguments.
 const script=[
 "$ErrorActionPreference='Stop';$ip=[IPAddress]::Parse($env:SG_H1_LAN_IP);",
 "$r=[Security.Cryptography.RSA]::Create(2048);",
 "$c=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=StudyGuard Direct H1',$r,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1);",
 "$san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new();$san.AddIpAddress($ip);$c.CertificateExtensions.Add($san.Build());",
 "$x=$c.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddDays(180));",
 "try{[Console]::Write(([Convert]::ToBase64String($x.RawData)+' '+[Convert]::ToBase64String($x.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$env:SG_H1_LAN_PW))))}finally{$x.Dispose();$r.Dispose()}"
 ].join('');
 const {stdout}=await win('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:15000,maxBuffer:48000,env:{...process.env,SG_H1_LAN_IP:ip,SG_H1_LAN_PW:pwd}});
 const [certDer,pfx]=stdout.trim().split(' '),cert=new X509Certificate(Buffer.from(certDer,'base64'));
 if(cert.checkIP(ip)!==ip||!pfx)throw Error('bad_local_certificate');
 return {certDer,pfx,pwd};
}
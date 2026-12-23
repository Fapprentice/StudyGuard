package cn.folotoy.passport.studio;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.*;
import android.bluetooth.le.*;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.io.IOException;
import org.json.JSONObject;

/** One visible manual task sync only. No service, autoConnect, bonding API, or scheduled scan. */
@SuppressLint("MissingPermission") // start + UI check runtime permissions; platform revocation is also handled.
final class BleTaskLink implements AutoCloseable {
    private record Event(String op, UUID uuid, int status, byte[] bytes, int mtu) {}
    private final Context ctx;
    private final BadgeVault vault;
    private final Object lifecycle=new Object();
    private final BlockingQueue<Event> events=new ArrayBlockingQueue<>(12);
    private final CountDownLatch found=new CountDownLatch(1);
    private final CountDownLatch collision=new CountDownLatch(1);
    private final CountDownLatch mtuReady=new CountDownLatch(1);
    private final CountDownLatch end=new CountDownLatch(1);
    private final long deadline=SystemClock.elapsedRealtime()+58_000L;
    private BluetoothLeScanner scanner;
    private BluetoothGatt gatt;
    private volatile BluetoothDevice candidate;
    private volatile boolean closed,scanFailed;
    private volatile int mtu=23;
    private BluetoothGattCharacteristic info,rx,reply;
    private byte[] nonce;
    private String did,binding;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Runnable expiry=this::close;

    BleTaskLink(Context context){ctx=context.getApplicationContext();vault=new BadgeVault(ctx);main.postDelayed(expiry,58_000);}
    static String[] permissions(){
        return Build.VERSION.SDK_INT>=31 ? new String[]{Manifest.permission.BLUETOOTH_SCAN,Manifest.permission.BLUETOOTH_CONNECT}
            : new String[]{Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION};
    }
    static boolean permitted(Context c){
        for(String p:permissions())if(c.checkSelfPermission(p)!=PackageManager.PERMISSION_GRANTED)return false;
        return true;
    }
    boolean active(){return !closed && end.getCount()!=0 && SystemClock.elapsedRealtime()<deadline;}
    static PhoneTodoSync.Refused refuse(String reason){return new PhoneTodoSync.Refused(reason);}
    private void live()throws PhoneTodoSync.Refused{if(!active())throw refuse("ble_ended");}
    private void offer(Event e){if(!closed && !events.offer(e))close();}
    private Event await(String op,UUID uuid,long cap)throws Exception{
        live();
        long delay=Math.min(cap,deadline-SystemClock.elapsedRealtime());
        Event e=events.poll(Math.max(1,delay),TimeUnit.MILLISECONDS);
        live();
        if(e==null)throw refuse("ble_timeout");
        if(e.op().equals("lost"))throw refuse("ble_ended");
        if(!op.equals(e.op())||!Objects.equals(uuid,e.uuid()))throw refuse("ble_link_error");
        if(e.status()!=BluetoothGatt.GATT_SUCCESS)throw refuse((e.status()==5||e.status()==15||e.status()==137)?"ble_pair_failed":"ble_link_error");
        return e;
    }
    private final ScanCallback scan=new ScanCallback(){
        @Override public void onScanResult(int t,ScanResult r){
            if(closed||r==null||r.getDevice()==null)return;
            synchronized(this){
                if(candidate==null){candidate=r.getDevice();found.countDown();}
                else if(!candidate.equals(r.getDevice()))collision.countDown();
            }
        }
        @Override public void onScanFailed(int n){scanFailed=true;found.countDown();}
    };
    private final BluetoothGattCallback cb=new BluetoothGattCallback(){
        @Override public void onConnectionStateChange(BluetoothGatt g,int status,int state){
            if(state==BluetoothProfile.STATE_CONNECTED && status==BluetoothGatt.GATT_SUCCESS)
                offer(new Event("connected",null,status,null,0));
            else if(state==BluetoothProfile.STATE_DISCONNECTED || status!=BluetoothGatt.GATT_SUCCESS){
                offer(new Event("lost",null,status,null,0));end.countDown();mtuReady.countDown();
            }
        }
        @Override public void onServicesDiscovered(BluetoothGatt g,int status){offer(new Event("services",null,status,null,0));}
        @Override public void onMtuChanged(BluetoothGatt g,int m,int status){if(status==BluetoothGatt.GATT_SUCCESS && m>=23 && m<=517)mtu=m;mtuReady.countDown();}
        @Override public void onCharacteristicRead(BluetoothGatt g,BluetoothGattCharacteristic c,byte[] value,int status){
            offer(new Event("read",c.getUuid(),status,value==null?null:value.clone(),0));
        }
        @Override @Deprecated public void onCharacteristicRead(BluetoothGatt g,BluetoothGattCharacteristic c,int status){
            byte[] value=c.getValue();offer(new Event("read",c.getUuid(),status,value==null?null:value.clone(),0));
        }
        @Override public void onCharacteristicWrite(BluetoothGatt g,BluetoothGattCharacteristic c,int status){
            offer(new Event("write",c.getUuid(),status,null,0));
        }
    };
    private byte[] read(BluetoothGatt g,BluetoothGattCharacteristic c,long cap)throws Exception{
        live();
        if(!g.readCharacteristic(c))throw refuse("ble_link_error");
        byte[] value=await("read",c.getUuid(),cap).bytes();
        if(value==null || value.length>512)throw refuse("ble_link_error");
        return value;
    }
    void open()throws Exception{
        live(); if(!permitted(ctx))throw refuse("ble_permission");
        synchronized(BadgeLan.CLIENT_LOCK){did=vault.did();}
        if(did.isEmpty())throw refuse("not_paired");
        BluetoothManager manager=ctx.getSystemService(BluetoothManager.class);
        BluetoothAdapter bt=manager==null?null:manager.getAdapter();
        if(bt==null||!bt.isEnabled())throw refuse("ble_disabled");
        BluetoothLeScanner s=bt.getBluetoothLeScanner(); if(s==null)throw refuse("ble_disabled");
        if(Build.VERSION.SDK_INT<31){
            android.location.LocationManager lm=ctx.getSystemService(android.location.LocationManager.class);
            if(Build.VERSION.SDK_INT<28||lm==null||!lm.isLocationEnabled())throw refuse("ble_location");
        }
        synchronized(lifecycle){
            live();scanner=s;
            s.startScan(Collections.singletonList(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(BleTaskFrames.SERVICE)).build()),
                new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),scan);
        }
        try{
            if(!found.await(7,TimeUnit.SECONDS)||candidate==null||scanFailed){live();throw refuse("ble_not_found");}
            if(collision.await(500,TimeUnit.MILLISECONDS)){live();throw refuse("ble_multiple");}
        }
        finally{synchronized(lifecycle){if(scanner!=null){try{s.stopScan(scan);}finally{scanner=null;}}}}
        BluetoothGatt g;
        synchronized(lifecycle){
            live();g=candidate.connectGatt(ctx,false,cb,BluetoothDevice.TRANSPORT_LE);gatt=g;
        }
        if(g==null)throw refuse("ble_link_error");
        await("connected",null,6500);
        if(!g.discoverServices())throw refuse("ble_link_error");
        await("services",null,5000);
        BluetoothGattService svc=g.getService(BleTaskFrames.SERVICE);
        if(svc==null || (info=svc.getCharacteristic(BleTaskFrames.INFO))==null ||
           (rx=svc.getCharacteristic(BleTaskFrames.RX))==null || (reply=svc.getCharacteristic(BleTaskFrames.REPLY))==null)
            throw refuse("ble_old_firmware");
        if(g.requestMtu(247)){
            // Callback may legitimately reject a larger MTU; use ATT default in that case.
            if(!mtuReady.await(4500,TimeUnit.MILLISECONDS))throw refuse("ble_link_error");
            live();
        }
        try{nonce=BleTaskFrames.nonce(read(g,info,4500),did);}
        catch(IllegalArgumentException ex){throw refuse(ex.getMessage());}
        // Server requires LE Secure Connections + MITM for REPLY. Let the OS present its passkey UI
        // on a read. No PP packet or task content has yet been written.
        byte[] gate=read(g,reply,35_000);
        if(!"{}".equals(new String(gate,StandardCharsets.US_ASCII)))throw refuse("ble_link_error");
    }
    JSONObject call(String op,JSONObject args)throws Exception{
        boolean v3=Arrays.asList("passport_todo_pull3","passport_todo_push3","passport_todo_offer3","passport_todo_claim3").contains(op); if(!v3&&!op.equals("passport_todo_pull2")&&!op.equals("passport_todo_push2"))throw refuse("unsupported_operation");
        synchronized(BadgeLan.CLIENT_LOCK){
            live();if(nonce==null||!did.equals(vault.did()))throw refuse("different_binding");
            byte[] key=vault.key(did),cid=vault.cid();
            try{
                binding=BadgeWire.hex(BadgeWire.mac(key,BadgeWire.bytes("PPv1-local-binding"),cid,BadgeWire.hex(did,6)));
                if((args.has("expectDid")&&!did.equals(args.getString("expectDid"))) ||
                   (args.has("expectBinding")&&!binding.equals(args.getString("expectBinding"))))throw refuse("different_binding");
                int id=BadgeLan.id();String challenge=BadgeWire.hex(BadgeWire.random(8));
                JSONObject q=BadgeLan.req(id,op).put("challenge",challenge);
                for(Iterator<String> it=args.keys();it.hasNext();){String k=it.next();if(!k.equals("expectDid")&&!k.equals("expectBinding")){
                    if(!(v3?Arrays.asList("epoch","seq","rev","base","items","expect","durable","target"):Arrays.asList("rev","base","ack","items","expect")).contains(k))throw refuse("unsupported_operation");
                    q.put(k,args.get(k));
                }}
                byte[] identity=BadgeWire.hex(did,6);
                byte[] signed=BadgeWire.envelope(key,cid,nonce,vault.next(),BadgeWire.bytes(q.toString()));
                byte[] packet=BleTaskFrames.wrap(key,cid,identity,nonce,BadgeWire.random(12),signed);
                Arrays.fill(signed,(byte)0);
                BluetoothGatt g; synchronized(lifecycle){live();g=gatt;} if(g==null)throw refuse("ble_ended");
                for(byte[] part:BleTaskFrames.split(packet,mtu)){
                    live();boolean issued;
                    if(Build.VERSION.SDK_INT>=33)issued=g.writeCharacteristic(rx,part,BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)==BluetoothStatusCodes.SUCCESS;
                    else{rx.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);rx.setValue(part);issued=g.writeCharacteristic(rx);}
                    if(!issued)throw refuse("ble_link_error");
                    await("write",rx.getUuid(),4800);
                }
                byte[] decrypted;
                try{decrypted=BleTaskFrames.unwrap(key,cid,identity,nonce,read(g,reply,4800));}
                catch(java.security.GeneralSecurityException ex){throw refuse("unverified");}
                JSONObject r=new JSONObject(new String(decrypted,StandardCharsets.UTF_8));
                if(BadgeLan.strictInt(r,"id",1)!=id || !(r.opt("ok") instanceof Boolean))throw refuse("unverified");
                if(v3 && !challenge.equals(r.optString("challenge")))throw refuse("unverified");
                if(!r.getBoolean("ok"))return r; // error still bound to this encrypted request, never a success
                if(v3){if(r.optInt("v",-1)!=3||!challenge.equals(r.optString("challenge")))throw refuse("unverified");}else BadgeLan.verifyTodo(key,challenge,r);
                if(op.endsWith("push2") && (BadgeLan.strictInt(q,"rev",1)!=BadgeLan.strictInt(r,"rev",1)||r.getJSONArray("changes").length()!=0))
                    throw refuse("unverified");
                return r.put("did",did).put("binding",binding).put("reply_verified",true);
            }finally{Arrays.fill(key,(byte)0);}
        }
    }
    @Override public void close(){
        synchronized(lifecycle){
            if(closed)return;closed=true;main.removeCallbacks(expiry);
            found.countDown();collision.countDown();mtuReady.countDown();end.countDown();events.clear();events.offer(new Event("lost",null,-1,null,0));
            if(scanner!=null){try{scanner.stopScan(scan);}catch(SecurityException|IllegalStateException ignored){/* permission/adapter already unavailable */}scanner=null;}
            if(gatt!=null){try{gatt.disconnect();}catch(SecurityException|IllegalStateException ignored){/* already unavailable */}finally{try{gatt.close();}catch(SecurityException ignored){/* revoked */}gatt=null;}}
        }
    }
}
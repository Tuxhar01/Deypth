'use client';

import React, { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

export interface EvidenceScene3DProps {
  step: number;
  isDark: boolean;
  paused: boolean;
}

function LayerCard({
  position,
  targetOpacity,
  color,
  scale = [1.8, 0.72, 0.06] as [number, number, number],
  active,
}: {
  position: [number, number, number];
  targetOpacity: number;
  color: string;
  scale?: [number, number, number];
  active: boolean;
}) {
  const meshRef = useRef<THREE.Mesh>(null);
  const matRef = useRef<THREE.MeshStandardMaterial>(null);

  useFrame((_, delta) => {
    if (!meshRef.current || !matRef.current) return;
    const goalZ = active ? position[2] : position[2] - 0.55;
    meshRef.current.position.z = THREE.MathUtils.lerp(
      meshRef.current.position.z,
      goalZ,
      Math.min(1, delta * 5),
    );
    matRef.current.opacity = THREE.MathUtils.lerp(
      matRef.current.opacity,
      targetOpacity,
      Math.min(1, delta * 5),
    );
  });

  return (
    <mesh ref={meshRef} position={position}>
      <boxGeometry args={scale} />
      <meshStandardMaterial
        ref={matRef}
        color={color}
        transparent
        opacity={targetOpacity}
        roughness={0.52}
        metalness={0.08}
      />
    </mesh>
  );
}

function ConnectionLines({ visible }: { visible: boolean }) {
  const lines = useMemo(() => {
    const pairs: Array<[[number, number, number], [number, number, number], string]> = [
      [[-1.6, 0.35, -0.35], [-0.1, 0.65, 0.15], '#1f4d3a'],
      [[-1.6, -0.35, -0.35], [-0.1, -0.55, 0.15], '#1f4d3a'],
      [[-0.1, 0.65, 0.15], [1.45, 0.45, 0.55], '#5fae8a'],
      [[-0.1, -0.55, 0.15], [1.45, -0.45, 0.55], '#9a4e1f'],
    ];
    return pairs.map(([a, b, color]) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...a),
        new THREE.Vector3(...b),
      ]);
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: visible ? 0.85 : 0.12,
      });
      return new THREE.Line(geo, mat);
    });
  }, [visible]);

  return (
    <group>
      {lines.map((lineObj, i) => (
        <primitive key={i} object={lineObj} />
      ))}
    </group>
  );
}

function SceneRig({ step, isDark, paused }: EvidenceScene3DProps) {
  const groupRef = useRef<THREE.Group>(null);

  useFrame((state, delta) => {
    if (!groupRef.current || paused) return;
    const targetRotY = state.pointer.x * 0.16;
    const targetRotX = -state.pointer.y * 0.1;
    groupRef.current.rotation.y = THREE.MathUtils.lerp(
      groupRef.current.rotation.y,
      targetRotY,
      Math.min(1, delta * 3.5),
    );
    groupRef.current.rotation.x = THREE.MathUtils.lerp(
      groupRef.current.rotation.x,
      targetRotX,
      Math.min(1, delta * 3.5),
    );
  });

  const surface = isDark ? '#1b201d' : '#fffdf8';
  const forest = isDark ? '#5fae8a' : '#1f4d3a';
  const copper = isDark ? '#e08a55' : '#9a4e1f';
  const slate = isDark ? '#36413b' : '#ded6c8';

  return (
    <group ref={groupRef}>
      {/* 1. Submitted Document Artifact */}
      <LayerCard
        position={[-1.65, 0, -0.45]}
        scale={[1.45, 1.85, 0.08]}
        color={surface}
        targetOpacity={step >= 0 ? 0.96 : 0.3}
        active={step >= 0}
      />
      {/* 2. Separated Factual Claims */}
      <LayerCard
        position={[-0.1, 0.62, 0.1]}
        scale={[1.4, 0.62, 0.08]}
        color={forest}
        targetOpacity={step >= 1 ? 0.94 : 0.18}
        active={step >= 1}
      />
      <LayerCard
        position={[-0.1, -0.52, 0.1]}
        scale={[1.4, 0.62, 0.08]}
        color={forest}
        targetOpacity={step >= 1 ? 0.94 : 0.18}
        active={step >= 1}
      />
      {/* 3. Evidence Passages & Source Layers */}
      <LayerCard
        position={[1.45, 0.5, 0.5]}
        scale={[1.45, 0.72, 0.08]}
        color={slate}
        targetOpacity={step >= 2 ? 0.95 : 0.15}
        active={step >= 2}
      />
      {/* 4. Connections */}
      <ConnectionLines visible={step >= 3} />
      {/* 5. Copper Contextual Omission Layer */}
      <LayerCard
        position={[1.45, -0.52, 0.62]}
        scale={[1.45, 0.72, 0.1]}
        color={copper}
        targetOpacity={step >= 4 ? 0.96 : 0.16}
        active={step >= 4}
      />
      {/* 6. Assembled Report Frame */}
      {step >= 5 && (
        <mesh position={[0, 0, -0.9]}>
          <boxGeometry args={[5.1, 2.55, 0.03]} />
          <meshStandardMaterial color={forest} transparent opacity={0.14} roughness={0.8} />
        </mesh>
      )}
    </group>
  );
}

export default function EvidenceScene3D({ step, isDark, paused }: EvidenceScene3DProps) {
  return (
    <Canvas
      dpr={[1, 1.5]}
      camera={{ position: [0, 0.2, 4.6], fov: 40 }}
      frameloop={paused ? 'demand' : 'always'}
      gl={{ antialias: true, alpha: true, powerPreference: 'low-power' }}
      style={{ width: '100%', height: '210px', pointerEvents: 'auto' }}
      aria-hidden="true"
    >
      <ambientLight intensity={isDark ? 0.8 : 1.05} />
      <directionalLight position={[3, 4, 5]} intensity={isDark ? 0.9 : 1.15} />
      <directionalLight position={[-3, -2, 3]} intensity={0.45} color="#9a4e1f" />
      <SceneRig step={step} isDark={isDark} paused={paused} />
    </Canvas>
  );
}

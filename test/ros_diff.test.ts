import test from 'node:test';
import assert from 'node:assert/strict';
import { diffRosSnapshots, parseRosSnapshot } from '../src/ssh/ros_diff.ts';

test('parseRosSnapshot extracts ROS env vars, availability, topics, and nodes', () => {
  const snapshot = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=42',
      'ENV:RMW_IMPLEMENTATION=rmw_cyclonedds_cpp',
      'ENV:ROS_LOCALHOST_ONLY=0',
      'ENV:ROS_DISTRO=jazzy',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/scan',
      '/cmd_vel',
      '__PI_TOPICS_END__',
      '__PI_NODES_START__',
      '/nav2_controller',
      '__PI_NODES_END__',
    ].join('\n'),
  );
  assert.equal(snapshot.ros2Available, true);
  assert.equal(snapshot.env.ROS_DOMAIN_ID, '42');
  assert.deepEqual(snapshot.topics, ['/cmd_vel', '/scan']);
  assert.deepEqual(snapshot.nodes, ['/nav2_controller']);
});

test('diffRosSnapshots highlights domain mismatch, localhost isolation, and graph differences', () => {
  const local = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=0',
      'ENV:ROS_LOCALHOST_ONLY=1',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/tf',
      '/local_only',
      '__PI_TOPICS_END__',
    ].join('\n'),
  );
  const remote = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=42',
      'ENV:ROS_LOCALHOST_ONLY=0',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/tf',
      '/scan',
      '__PI_TOPICS_END__',
    ].join('\n'),
  );
  const report = diffRosSnapshots(local, remote);
  assert.equal(report.envMismatches.length, 2);
  assert.deepEqual(report.topics, {
    shared: ['/tf'],
    localOnly: ['/local_only'],
    remoteOnly: ['/scan'],
  });
  assert.ok(report.findings.some((f) => f.includes('ROS_LOCALHOST_ONLY=1')));
  assert.ok(report.suggestions.some((s) => s.includes('ROS_DOMAIN_ID')));
});

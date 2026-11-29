// A small test bench of avg2: the reset, then three cycles. It shows the timing of a cycle: the inputs change at a
// falling edge of the clock, the block takes them at the next rising edge, and the output of the cycle is read at
// the falling edge after it.
`timescale 1ns/1ps
module smoke_tb;
    reg clk = 0, rst = 1, en = 0;
    reg signed [7:0] x = 0;
    wire signed [7:0] y;
    avg2 dut (.clk(clk), .rst(rst), .en(en), .x(x), .y(y));
    always #5 clk = ~clk;

    task cycle(input e, input signed [7:0] v);
        begin
            en = e; x = v;            // at a falling edge
            @(negedge clk);           // one rising edge passes
            $display("en=%0d x=%0d -> y=%0d", e, v, y);
        end
    endtask

    initial begin
        @(negedge clk);
        @(negedge clk);               // two rising edges with rst = 1
        rst = 0;
        cycle(1, 8'sd6);
        cycle(1, 8'sd10);
        cycle(0, 8'sd100);
        $finish;
    end
endmodule
